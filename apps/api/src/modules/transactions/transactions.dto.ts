import { dec } from '../../domain/decimal.js';
import { isPackageUnit, wholePackages } from '../../domain/units.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { money, qty } from '../catalog/catalog.dto.js';

export const transactionDetailInclude = {
  party: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  voidedBy: { select: { id: true, name: true } },
  lines: {
    orderBy: { lineNo: 'asc' },
    include: {
      item: {
        select: { id: true, name: true, nameHi: true, baseUnit: { select: { code: true } } },
      },
      godown: { select: { id: true, code: true, name: true } },
      toGodown: { select: { id: true, code: true, name: true } },
      unit: { select: { id: true, code: true, kind: true } },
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
      quantityBase: true,
      unitFactor: true,
      unit: { select: { code: true, kind: true } },
      item: { select: { id: true, name: true, baseUnit: { select: { code: true } } } },
    },
  },
} satisfies Prisma.TransactionInclude;

type ListRow = Prisma.TransactionGetPayload<{ include: typeof transactionListInclude }>;

export const transactionListDto = (t: ListRow) => ({
  ...summary(t),
  items: t.lines.map((l) => ({
    item: { id: l.item.id, name: l.item.name },
    quantity: qty(l.quantity),
    unit: l.unit.code,
    packages: linePackages(l),
  })),
});

/**
 * Bags are shown whole ("2 bori + 15 kg", never "2.5 bori"). Lines posted before sizes were
 * recorded use quantityBase / quantity as their size.
 */
function linePackages(l: {
  quantity: Prisma.Decimal;
  quantityBase: Prisma.Decimal;
  unitFactor: Prisma.Decimal | null;
  unit: { kind: string };
  item: { baseUnit: { code: string } };
}) {
  if (!isPackageUnit(l.unit) || dec(l.quantity).isZero()) return null;
  const size = l.unitFactor ?? dec(l.quantityBase).div(dec(l.quantity));
  return wholePackages(l.quantityBase, size, l.item.baseUnit.code);
}

export const transactionDetailDto = (t: Detail) => ({
  ...summary(t),
  lines: t.lines.map((l) => ({
    lineNo: l.lineNo,
    item: { id: l.item.id, name: l.item.name, nameHi: l.item.nameHi },
    godown: l.godown,
    toGodown: l.toGodown,
    unit: l.unit,
    quantity: qty(l.quantity),
    quantityBase: qty(l.quantityBase),
    packages: linePackages(l),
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
