import { dec, ZERO } from '../../domain/decimal.js';
import {
  grossProfit,
  purchaseCost,
  type PurchaseCost,
  type SoldLine,
} from '../../domain/profit.js';
import { istDayRange } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { money, qty } from '../catalog/catalog.dto.js';
import type { Tx } from '../posting/posting.service.js';

type Reader = Db | Tx;

/** The latest posted purchase of each product, as a cost per base unit. */
export async function latestPurchaseCosts(
  db: Reader,
  businessId: string,
  itemIds: readonly string[],
): Promise<Map<string, PurchaseCost>> {
  const costs = new Map<string, PurchaseCost>();
  for (const itemId of new Set(itemIds)) {
    const latest = await db.transactionLine.findFirst({
      where: { businessId, itemId, transaction: { type: 'PURCHASE', status: 'POSTED' } },
      orderBy: [{ transaction: { occurredAt: 'desc' } }, { transaction: { voucherNo: 'desc' } }],
      select: { transactionId: true, transaction: { select: { voucherNo: true } } },
    });
    if (!latest) continue;
    const lines = await db.transactionLine.findMany({
      where: { businessId, itemId, transactionId: latest.transactionId },
      select: { quantityBase: true, amount: true },
    });
    const cost = purchaseCost(
      lines.map((l) => ({ quantityBase: dec(l.quantityBase), amount: dec(l.amount) })),
      `#${latest.transaction.voucherNo}`,
    );
    if (cost) costs.set(itemId, cost);
  }
  return costs;
}

/**
 * Gross profit of posted sales, each costed at the latest purchase of its product made before
 * it (by date, then voucher number). Read-only.
 */
export async function profitOfSales(
  db: Reader,
  businessId: string,
  where: { transactionIds?: string[]; from?: Date; to?: Date },
) {
  const scope = {
    businessId,
    status: 'POSTED' as const,
    ...(where.transactionIds && { id: { in: where.transactionIds } }),
    ...((where.from || where.to) && {
      occurredAt: { ...(where.from && { gte: where.from }), ...(where.to && { lt: where.to }) },
    }),
  };
  const [sales, purchases, transactions] = await Promise.all([
    db.transactionLine.findMany({
      where: { businessId, transaction: { ...scope, type: 'SALE' } },
      include: {
        transaction: { select: { voucherNo: true, occurredAt: true } },
        item: {
          select: { id: true, name: true, nameHi: true, baseUnit: { select: { code: true } } },
        },
      },
      orderBy: [{ transaction: { voucherNo: 'asc' } }, { lineNo: 'asc' }],
    }),
    db.transaction.aggregate({
      where: { ...scope, type: 'PURCHASE' },
      _sum: { totalAmount: true, paidAmount: true },
    }),
    db.transaction.findMany({
      where: { ...scope, type: { in: ['SALE', 'PAYMENT_IN', 'PAYMENT_OUT', 'PURCHASE'] } },
      select: { type: true, totalAmount: true, paidAmount: true },
    }),
  ]);

  const itemIds = [...new Set(sales.map((s) => s.itemId))];
  const history = itemIds.length
    ? await db.transactionLine.findMany({
        where: {
          businessId,
          itemId: { in: itemIds },
          transaction: { type: 'PURCHASE', status: 'POSTED' },
        },
        select: {
          itemId: true,
          transactionId: true,
          quantityBase: true,
          amount: true,
          transaction: { select: { voucherNo: true, occurredAt: true } },
        },
      })
    : [];

  const costBefore = (itemId: string, at: Date, voucherNo: number): PurchaseCost | null => {
    const earlier = history.filter(
      (h) =>
        h.itemId === itemId &&
        (h.transaction.occurredAt < at ||
          (h.transaction.occurredAt.getTime() === at.getTime() &&
            h.transaction.voucherNo < voucherNo)),
    );
    if (earlier.length === 0) return null;
    const latest = earlier.reduce((a, b) =>
      b.transaction.occurredAt > a.transaction.occurredAt ||
      (b.transaction.occurredAt.getTime() === a.transaction.occurredAt.getTime() &&
        b.transaction.voucherNo > a.transaction.voucherNo)
        ? b
        : a,
    );
    return purchaseCost(
      earlier
        .filter((h) => h.transactionId === latest.transactionId)
        .map((h) => ({ quantityBase: dec(h.quantityBase), amount: dec(h.amount) })),
      `#${latest.transaction.voucherNo}`,
    );
  };

  const sold: (SoldLine & { voucherNo: number })[] = sales.map((s) => ({
    itemId: s.itemId,
    quantityBase: dec(s.quantityBase),
    amount: dec(s.amount),
    cost: costBefore(s.itemId, s.transaction.occurredAt, s.transaction.voucherNo),
    voucherNo: s.transaction.voucherNo,
  }));
  const result = grossProfit(sold);
  const itemById = new Map(sales.map((s) => [s.itemId, s.item]));

  const sumOf = (type: string, field: 'totalAmount' | 'paidAmount') =>
    transactions.filter((t) => t.type === type).reduce((acc, t) => acc.plus(dec(t[field])), ZERO);

  return {
    basis: 'LATEST_PURCHASE_COST' as const,
    revenue: money(result.revenue),
    purchases: money(dec(purchases._sum.totalAmount ?? 0)),
    costOfGoodsSold: money(result.costOfGoodsSold),
    grossProfit: result.grossProfit ? money(result.grossProfit) : null,
    profitOnCostedSales: money(result.profitOnCostedSales),
    complete: result.complete,
    cashReceived: money(sumOf('SALE', 'paidAmount').plus(sumOf('PAYMENT_IN', 'totalAmount'))),
    cashPaid: money(sumOf('PURCHASE', 'paidAmount').plus(sumOf('PAYMENT_OUT', 'totalAmount'))),
    udhaarGiven: money(sumOf('SALE', 'totalAmount').minus(sumOf('SALE', 'paidAmount'))),
    udhaarTaken: money(sumOf('PURCHASE', 'totalAmount').minus(sumOf('PURCHASE', 'paidAmount'))),
    lines: result.lines.map((l, i) => {
      const item = itemById.get(l.itemId)!;
      return {
        ref: `#${sold[i]!.voucherNo}`,
        item: { id: item.id, name: item.name, nameHi: item.nameHi },
        quantityBase: qty(l.quantityBase),
        baseUnit: item.baseUnit.code,
        revenue: money(l.amount),
        costPerBase: l.cost ? money(l.cost.costPerBase) : null,
        costSource: l.cost?.source ?? null,
        costOfGoods: l.costOfGoods ? money(l.costOfGoods) : null,
        profit: l.profit ? money(l.profit) : null,
      };
    }),
    missingCost: result.missingCostItemIds.map((id) => {
      const item = itemById.get(id)!;
      return { id: item.id, name: item.name, nameHi: item.nameHi };
    }),
  };
}

export type ProfitReport = Awaited<ReturnType<typeof profitOfSales>>;

/** "Aaj kitna profit hua?" — today's posted sales (India time). */
export async function profitToday(db: Db, businessId: string) {
  return profitForPeriod(db, businessId, {});
}

/**
 * "Kitna profit hua?" for a day (today, or N days ago: "kal" = 1), the last 7 days ("is hafte"),
 * or this calendar month ("is mahine"), all in India time.
 */
export async function profitForPeriod(
  db: Db,
  businessId: string,
  when: { daysAgo?: number; period?: 'DAY' | 'WEEK' | 'MONTH' },
) {
  const range = periodRange(when);
  return { period: range.label, ...(await profitOfSales(db, businessId, range)) };
}

/**
 * A day (today, or N days ago: "kal" = 1), the last 7 days ("is hafte") or this calendar month
 * ("is mahine"), in India time: the [from, to) instants and how to show it.
 */
export function periodRange({
  daysAgo = 0,
  period = 'DAY',
}: {
  daysAgo?: number;
  period?: 'DAY' | 'WEEK' | 'MONTH';
}): {
  from: Date;
  to: Date;
  label: { day: string } | { from: string; to: string; kind: 'WEEK' | 'MONTH' };
} {
  const today = istDayRange();
  if (period === 'WEEK' || period === 'MONTH') {
    const from =
      period === 'WEEK'
        ? istDayRange(undefined, today.start.getTime() - 6 * DAY + 12 * HOUR)
        : istDayRange(`${today.day.slice(0, 8)}01`);
    return {
      from: from.start,
      to: today.end,
      label: { from: from.day, to: today.day, kind: period },
    };
  }
  const days = Math.min(Math.max(daysAgo, 0), 366);
  const { day, start, end } = istDayRange(
    undefined,
    today.start.getTime() - days * DAY + 12 * HOUR,
  );
  return { from: start, to: end, label: { day } };
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
