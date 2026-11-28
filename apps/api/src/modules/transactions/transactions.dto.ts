import { dec } from '../../domain/decimal.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { money, qty } from '../catalog/catalog.dto.js';

export const transactionDetailInclude = {
  party: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  voidedBy: { select: { id: true, name: true } },
  lines: {
    orderBy: { lineNo: 'asc' },
    include: {
      item: { select: { id: true, name: true, nameHi: true } },
      godown: { select: { id: true, code: true, name: true } },
      toGodown: { select: { id: true, code: true, name: true } },
      unit: { select: { id: true, code: true } },
      rateUnit: { select: { id: true, code: true } },
    },
  },
  movements: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      item: { select: { id: true, name: true } },
      godown: { select: { id: true, code: true } },
    },
  },
  ledgerEntries: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { party: { select: { id: true, name: true } } },
  },
} satisfies Prisma.TransactionInclude;

type Detail = Prisma.TransactionGetPayload<{ include: typeof transactionDetailInclude }>;

function summary(t: Omit<Detail, 'lines' | 'movements' | 'ledgerEntries'>) {
  const isTrade = t.type === 'SALE' || t.type === 'PURCHASE';
  return {
    id: t.id,
    voucherNo: t.voucherNo,
    type: t.type,
    status: t.status,
    occurredAt: t.occurredAt.toISOString(),
    party: t.party,
    totalAmount: money(t.totalAmount),
    paidAmount: money(t.paidAmount),
    /** Sale/purchase amount left on credit (udhaar) at the time of posting. */
    creditAmount: isTrade ? money(dec(t.totalAmount).minus(dec(t.paidAmount))) : '0.00',
    paymentMode: t.paymentMode,
    notes: t.notes,
    negativeStockOverride: t.negativeStockOverride,
    overrideReason: t.overrideReason,
    void: t.voidedAt
      ? { at: t.voidedAt.toISOString(), by: t.voidedBy, reason: t.voidReason }
      : null,
    createdBy: t.createdBy,
    createdAt: t.createdAt.toISOString(),
  };
}

export const transactionListInclude = {
  party: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  voidedBy: { select: { id: true, name: true } },
  lines: {
    orderBy: { lineNo: 'asc' },
    select: {
      quantity: true,
      unit: { select: { code: true } },
      item: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.TransactionInclude;

type ListRow = Prisma.TransactionGetPayload<{ include: typeof transactionListInclude }>;

export const transactionListDto = (t: ListRow) => ({
  ...summary(t),
  items: t.lines.map((l) => ({ item: l.item, quantity: qty(l.quantity), unit: l.unit.code })),
});

export const transactionDetailDto = (t: Detail) => ({
  ...summary(t),
  lines: t.lines.map((l) => ({
    lineNo: l.lineNo,
    item: l.item,
    godown: l.godown,
    toGodown: l.toGodown,
    unit: l.unit,
    quantity: qty(l.quantity),
    quantityBase: qty(l.quantityBase),
    /** Base units per package on this line (e.g. 50 kg per bori); older lines derive it. */
    unitFactor: dec(
      l.unitFactor ?? (dec(l.quantity).isZero() ? 1 : dec(l.quantityBase).div(dec(l.quantity))),
    )
      .toDecimalPlaces(6)
      .toString(),
    rate: l.rate === null ? null : money(l.rate),
    rateUnit: l.rateUnit,
    amount: money(l.amount),
  })),
  stockMovements: t.movements.map((m) => ({
    id: m.id,
    type: m.type,
    item: m.item,
    godown: m.godown,
    quantityBase: qty(m.quantityBase),
    occurredAt: m.occurredAt.toISOString(),
  })),
  ledgerEntries: t.ledgerEntries.map((e) => ({
    id: e.id,
    type: e.type,
    party: e.party,
    amount: money(e.amount),
    balanceAfter: money(e.balanceAfter),
  })),
});
