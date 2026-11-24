import { dec, sum, ZERO, type Dec } from '../../domain/decimal.js';
import type { PaymentMode } from '../../generated/prisma/client.js';
import { istDayRange } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { money, qty } from '../catalog/catalog.dto.js';
import { transactionListDto, transactionListInclude } from '../transactions/transactions.dto.js';

const MODES: PaymentMode[] = ['CASH', 'UPI', 'BANK'];

/**
 * One business day (India time) at a glance. Sums posted transactions only; voided ones are
 * excluded. All figures are read from stored transactions and cached balances, never recomputed
 * differently from the posting engine.
 */
export async function dashboardSummary(db: Db, businessId: string, date?: string) {
  const { day, start, end } = istDayRange(date);

  const [byType, byMode, parties, balances, recent] = await Promise.all([
    db.transaction.groupBy({
      by: ['type'],
      where: { businessId, status: 'POSTED', occurredAt: { gte: start, lt: end } },
      _sum: { totalAmount: true, paidAmount: true },
      _count: { _all: true },
    }),
    db.transaction.groupBy({
      by: ['type', 'paymentMode'],
      where: {
        businessId,
        status: 'POSTED',
        occurredAt: { gte: start, lt: end },
        type: { in: ['SALE', 'PURCHASE', 'PAYMENT_IN', 'PAYMENT_OUT'] },
        paymentMode: { not: null },
      },
      _sum: { totalAmount: true, paidAmount: true },
    }),
    db.party.findMany({ where: { businessId, balance: { not: 0 } }, select: { balance: true } }),
    db.stockBalance.findMany({
      where: { businessId },
      include: {
        godown: { select: { id: true, code: true, name: true } },
        item: { select: { id: true, name: true, baseUnit: { select: { code: true } } } },
      },
    }),
    db.transaction.findMany({
      where: { businessId },
      include: transactionListInclude,
      orderBy: { voucherNo: 'desc' },
      take: 5,
    }),
  ]);

  const typeTotals = (type: string) => {
    const row = byType.find((r) => r.type === type);
    const total = dec(row?._sum.totalAmount ?? 0);
    const paid = dec(row?._sum.paidAmount ?? 0);
    return { count: row?._count._all ?? 0, total, paid };
  };
  const sales = typeTotals('SALE');
  const purchases = typeTotals('PURCHASE');
  const paymentsIn = typeTotals('PAYMENT_IN');
  const paymentsOut = typeTotals('PAYMENT_OUT');

  // Money received: paid at the counter on sales + payments received. Money paid: the reverse.
  const flow = (direction: 'in' | 'out') => {
    const [trade, payment] =
      direction === 'in' ? ['SALE', 'PAYMENT_IN'] : ['PURCHASE', 'PAYMENT_OUT'];
    const byModeTotals = Object.fromEntries(
      MODES.map((mode) => {
        const amount = sum(
          byMode
            .filter((r) => r.paymentMode === mode && (r.type === trade || r.type === payment))
            .map((r) => dec((r.type === trade ? r._sum.paidAmount : r._sum.totalAmount) ?? 0)),
        );
        return [mode, money(amount)];
      }),
    );
    const total = sum(Object.values(byModeTotals).map((v) => dec(v)));
    return { total: money(total), byMode: byModeTotals };
  };

  const partyBalances = parties.map((p) => dec(p.balance));

  const godowns = new Map<
    string,
    { godown: (typeof balances)[number]['godown']; itemsInStock: number; totals: Map<string, Dec> }
  >();
  const negativeStock: { godown: string; item: string; quantityBase: string; baseUnit: string }[] =
    [];
  for (const b of balances) {
    const entry = godowns.get(b.godownId) ?? {
      godown: b.godown,
      itemsInStock: 0,
      totals: new Map<string, Dec>(),
    };
    const quantity = dec(b.quantity);
    if (quantity.gt(0)) entry.itemsInStock += 1;
    if (quantity.lt(0)) {
      negativeStock.push({
        godown: b.godown.code,
        item: b.item.name,
        quantityBase: qty(quantity),
        baseUnit: b.item.baseUnit.code,
      });
    }
    const unit = b.item.baseUnit.code;
    entry.totals.set(unit, (entry.totals.get(unit) ?? ZERO).plus(quantity));
    godowns.set(b.godownId, entry);
  }

  return {
    date: day,
    sales: {
      count: sales.count,
      total: money(sales.total),
      receivedAtSale: money(sales.paid),
      onCredit: money(sales.total.minus(sales.paid)),
    },
    purchases: {
      count: purchases.count,
      total: money(purchases.total),
      paidAtPurchase: money(purchases.paid),
      onCredit: money(purchases.total.minus(purchases.paid)),
    },
    payments: {
      receivedCount: paymentsIn.count,
      received: money(paymentsIn.total),
      paidCount: paymentsOut.count,
      paid: money(paymentsOut.total),
    },
    moneyIn: flow('in'),
    moneyOut: flow('out'),
    outstanding: {
      totalReceivable: money(sum(partyBalances.filter((b) => b.gt(0)))),
      receivableParties: partyBalances.filter((b) => b.gt(0)).length,
      totalPayable: money(sum(partyBalances.filter((b) => b.lt(0))).abs()),
      payableParties: partyBalances.filter((b) => b.lt(0)).length,
    },
    stock: {
      godowns: [...godowns.values()]
        .sort((a, b) => a.godown.code.localeCompare(b.godown.code))
        .map((g) => ({
          godown: g.godown,
          itemsInStock: g.itemsInStock,
          totals: [...g.totals.entries()].map(([unit, quantity]) => ({
            unit,
            quantity: qty(quantity),
          })),
        })),
      negativeStock,
    },
    recentTransactions: recent.map(transactionListDto),
  };
}
