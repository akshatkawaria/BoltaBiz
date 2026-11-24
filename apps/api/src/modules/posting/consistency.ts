import { dec, ZERO } from '../../domain/decimal.js';
import type { Db } from '../../lib/prisma.js';

export type BalanceMismatch = { key: string; cached: string; fromHistory: string };

/**
 * Recomputes every cached balance from the append-only history and reports differences.
 * stock_balances must equal SUM(stock_movements); parties.balance must equal SUM(ledger_entries).
 * An empty result means the books are consistent.
 */
export async function findBalanceMismatches(
  db: Db,
  businessId: string,
): Promise<{ stock: BalanceMismatch[]; parties: BalanceMismatch[] }> {
  const [movementSums, stockBalances, ledgerSums, parties] = await Promise.all([
    db.stockMovement.groupBy({
      by: ['godownId', 'itemId'],
      where: { businessId },
      _sum: { quantityBase: true },
    }),
    db.stockBalance.findMany({ where: { businessId } }),
    db.ledgerEntry.groupBy({ by: ['partyId'], where: { businessId }, _sum: { amount: true } }),
    db.party.findMany({ where: { businessId }, select: { id: true, balance: true } }),
  ]);

  const stock: BalanceMismatch[] = [];
  const history = new Map(
    movementSums.map((m) => [`${m.godownId}:${m.itemId}`, dec(m._sum.quantityBase ?? 0)]),
  );
  const keys = new Set([
    ...history.keys(),
    ...stockBalances.map((b) => `${b.godownId}:${b.itemId}`),
  ]);
  const cachedStock = new Map(
    stockBalances.map((b) => [`${b.godownId}:${b.itemId}`, dec(b.quantity)]),
  );
  for (const key of keys) {
    const cached = cachedStock.get(key) ?? ZERO;
    const fromHistory = history.get(key) ?? ZERO;
    if (!cached.eq(fromHistory)) {
      stock.push({ key, cached: cached.toFixed(3), fromHistory: fromHistory.toFixed(3) });
    }
  }

  const partyMismatches: BalanceMismatch[] = [];
  const ledger = new Map(ledgerSums.map((l) => [l.partyId, dec(l._sum.amount ?? 0)]));
  for (const party of parties) {
    const cached = dec(party.balance);
    const fromHistory = ledger.get(party.id) ?? ZERO;
    if (!cached.eq(fromHistory)) {
      partyMismatches.push({
        key: party.id,
        cached: cached.toFixed(2),
        fromHistory: fromHistory.toFixed(2),
      });
    }
  }

  return { stock, parties: partyMismatches };
}
