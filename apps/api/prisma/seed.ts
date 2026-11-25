/* eslint-disable no-console -- CLI script: printing a summary is its job. */
// Seeds the local development database with the demo business.
// Run with `pnpm db:seed` (or automatically by `prisma migrate reset`). Destroys existing data.
import { loadRootEnvFile } from '../src/config/loadEnvFile.js';
import { dec } from '../src/domain/decimal.js';
import { fromBaseQuantity, buildItemUnitFactors } from '../src/domain/units.js';
import { resetAllData } from '../src/lib/dbReset.js';
import { createPrismaClient } from '../src/lib/prisma.js';
import { findBalanceMismatches } from '../src/modules/posting/consistency.js';
import { seedDemo } from '../src/seed/demoData.js';
import { assertOnlyDemoData } from '../src/seed/demoSafety.js';

loadRootEnvFile();
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set (copy .env.example to .env)');

const db = createPrismaClient(url);

try {
  await assertOnlyDemoData(db); // never wipe a database that holds real businesses
  await resetAllData(db);
  const { businessId } = await seedDemo(db);

  const mismatches = await findBalanceMismatches(db, businessId);
  if (mismatches.stock.length || mismatches.parties.length) {
    throw new Error(`Seed produced inconsistent balances: ${JSON.stringify(mismatches)}`);
  }

  // Human-readable summary.
  const [business, balances, parties, txnCount] = await Promise.all([
    db.business.findUniqueOrThrow({ where: { id: businessId } }),
    db.stockBalance.findMany({
      where: { businessId },
      include: { godown: true, item: { include: { units: { include: { unit: true } } } } },
      orderBy: [{ godown: { code: 'asc' } }, { item: { name: 'asc' } }],
    }),
    db.party.findMany({ where: { businessId }, orderBy: { name: 'asc' } }),
    db.transaction.count({ where: { businessId } }),
  ]);

  console.log(`\nSeeded "${business.name}" (${txnCount} transactions)\n\nStock:`);
  console.table(
    balances
      .filter((b) => !dec(b.quantity).isZero())
      .map((b) => {
        const bag = b.item.units.find((u) => u.unit.code === 'bori' || u.unit.code === 'katta');
        const factors = buildItemUnitFactors(b.item);
        return {
          godown: b.godown.code,
          item: b.item.name,
          kg: dec(b.quantity).toFixed(3),
          bags: bag
            ? `${fromBaseQuantity(factors, b.quantity, bag.unitId).toString()} ${bag.unit.code}`
            : '',
        };
      }),
  );
  console.log('Party balances (+ owes us, − we owe):');
  console.table(
    parties.map((p) => ({ party: p.name, type: p.type, balance: dec(p.balance).toFixed(2) })),
  );
  console.log('Consistency check: OK (cached balances match movement and ledger history)\n');
} finally {
  await db.$disconnect();
}
