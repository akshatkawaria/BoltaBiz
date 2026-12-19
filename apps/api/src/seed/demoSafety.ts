import { resolveAppEnv } from '../config/appEnv.js';
import { dec } from '../domain/decimal.js';
import { istDayRange } from '../lib/http.js';
import type { Db } from '../lib/prisma.js';
import { dashboardSummary } from '../modules/dashboard/dashboard.service.js';
import { findBalanceMismatches } from '../modules/posting/consistency.js';
import { DEMO } from './demoData.js';

/**
 * Refuses to wipe a database that holds anything other than the demo business, so a demo reset
 * can never destroy real records (e.g. if DATABASE_URL points at the wrong database).
 */
export async function assertOnlyDemoData(db: Db): Promise<void> {
  if (process.env.NODE_ENV === 'production' || resolveAppEnv(process.env) === 'production') {
    throw new Error('Refusing to reset demo data in production (NODE_ENV or APP_ENV)');
  }
  const businesses = await db.business.findMany({ select: { name: true } });
  const foreign = businesses.filter((b) => b.name !== DEMO.business.name);
  if (foreign.length > 0) {
    throw new Error(
      `Refusing to reset: this database contains ${foreign.length} business(es) other than the demo ` +
        `("${foreign[0]!.name}"${foreign.length > 1 ? ', …' : ''}). Point DEMO_DATABASE_URL at a separate database.`,
    );
  }
}

/**
 * Checks that the figures the app shows equal what is stored, via independent SQL:
 * cached balances vs history, and today's dashboard vs direct sums.
 * Returns a list of problems (empty when everything matches).
 */
export async function verifyDemoFigures(db: Db, businessId: string): Promise<string[]> {
  const problems: string[] = [];
  const mismatches = await findBalanceMismatches(db, businessId);
  if (mismatches.stock.length)
    problems.push(`stock balance mismatches: ${JSON.stringify(mismatches.stock)}`);
  if (mismatches.parties.length)
    problems.push(`party balance mismatches: ${JSON.stringify(mismatches.parties)}`);

  const { day, start, end } = istDayRange();
  const dash = await dashboardSummary(db, businessId, day);

  const sql = await db.$queryRaw<{ type: string; total: string; paid: string; n: bigint }[]>`
    SELECT "type"::text AS type, COALESCE(SUM("totalAmount"), 0)::text AS total,
           COALESCE(SUM("paidAmount"), 0)::text AS paid, COUNT(*) AS n
    FROM "transactions"
    WHERE "businessId" = ${businessId} AND "status" = 'POSTED'
      AND "occurredAt" >= ${start} AND "occurredAt" < ${end}
    GROUP BY "type"`;
  const row = (type: string) => sql.find((r) => r.type === type);
  const check = (label: string, shown: string, stored: string | undefined) => {
    if (!dec(shown).eq(dec(stored ?? 0)))
      problems.push(`${label}: dashboard ${shown} ≠ database ${stored ?? 0}`);
  };
  check('sales total today', dash.sales.total, row('SALE')?.total);
  check('sales received today', dash.sales.receivedAtSale, row('SALE')?.paid);
  check('purchases total today', dash.purchases.total, row('PURCHASE')?.total);
  if (dash.sales.count !== Number(row('SALE')?.n ?? 0)) problems.push('sales count today differs');

  // Party balances recomputed from the ledger history.
  const [owed] = await db.$queryRaw<{ receivable: string; payable: string }[]>`
    SELECT COALESCE(SUM(b) FILTER (WHERE b > 0), 0)::text AS receivable,
           COALESCE(-SUM(b) FILTER (WHERE b < 0), 0)::text AS payable
    FROM (SELECT SUM("amount") AS b FROM "ledger_entries"
          WHERE "businessId" = ${businessId} GROUP BY "partyId") per_party`;
  check('total receivable', dash.outstanding.totalReceivable, owed?.receivable);
  check('total payable', dash.outstanding.totalPayable, owed?.payable);
  return problems;
}
