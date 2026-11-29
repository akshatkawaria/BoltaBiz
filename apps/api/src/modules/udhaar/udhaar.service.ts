import {
  applyAllocationsSchema,
  dueDateChangeSchema,
  partyTermsSchema,
  udhaarSettingsSchema,
  type UdhaarSide,
} from '@boltabiz/shared';
import { ageingBucket, daysOverdue, localDate, toDateColumn } from '../../domain/businessDate.js';
import { dec, sum, ZERO, type Dec } from '../../domain/decimal.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { allocate, loadBills, loadPayments, type Bill, type OpenPayment } from './openItems.js';

/** Row locks (taken in `allocate`) serialise concurrent allocations; no wider isolation needed. */
const TX_OPTIONS = { timeout: 15_000 };

const ownerOnly = (actor: ActorContext, what: string) => {
  if (actor.role !== 'OWNER') throw new AppError('FORBIDDEN', `Only the owner can ${what}`);
};

export async function businessClock(db: Db, businessId: string, now = new Date()) {
  const b = await db.business.findUniqueOrThrow({
    where: { id: businessId },
    select: { timezone: true, defaultPaymentTermDays: true },
  });
  return { ...b, today: localDate(now, b.timezone) };
}

export async function updateSettings(db: Db, actor: ActorContext, raw: unknown) {
  ownerOnly(actor, 'change udhaar settings');
  const input = parseInput(udhaarSettingsSchema, raw);
  const b = await db.business.update({
    where: { id: actor.businessId },
    data: {
      ...(input.timezone && { timezone: input.timezone }),
      ...(input.defaultPaymentTermDays !== undefined && {
        defaultPaymentTermDays: input.defaultPaymentTermDays,
      }),
    },
    select: { timezone: true, defaultPaymentTermDays: true },
  });
  return b;
}

/** A party's own credit term; applies to its future bills only. */
export async function setPartyTerms(db: Db, actor: ActorContext, partyId: string, raw: unknown) {
  ownerOnly(actor, 'change credit terms');
  const input = parseInput(partyTermsSchema, raw);
  const { count } = await db.party.updateMany({
    where: { businessId: actor.businessId, id: partyId },
    data: { paymentTermDays: input.paymentTermDays },
  });
  if (count === 0) throw new AppError('NOT_FOUND', 'Party not found');
  return { partyId, paymentTermDays: input.paymentTermDays };
}

/** Sets or clears a bill's due date; every change is kept with who, when and why. */
export async function changeDueDate(db: Db, actor: ActorContext, billId: string, raw: unknown) {
  ownerOnly(actor, 'change due dates');
  const input = parseInput(dueDateChangeSchema, raw);
  return db.$transaction(async (tx) => {
    const [bill] = await loadBills(tx, actor.businessId, { billIds: [billId] });
    if (!bill)
      throw new AppError('NOT_FOUND', 'No open or settled bill with this id in this business');
    await tx.dueDateChange.create({
      data: {
        businessId: actor.businessId,
        transactionId: bill.id,
        oldDueDate: bill.dueDate ? toDateColumn(bill.dueDate) : null,
        newDueDate: input.dueDate ? toDateColumn(input.dueDate) : null,
        reason: input.reason,
        changedById: actor.userId,
      },
    });
    await tx.transaction.update({
      where: { businessId_id: { businessId: actor.businessId, id: bill.id } },
      data: { dueDate: input.dueDate ? toDateColumn(input.dueDate) : null, paymentTermDays: null },
    });
    return { billId: bill.id, dueDate: input.dueDate, previous: bill.dueDate };
  }, TX_OPTIONS);
}

/** Applies a payment already posted ("on account") to open bills: an explicit owner action. */
export async function applyAllocations(db: Db, actor: ActorContext, raw: unknown) {
  ownerOnly(actor, 'allocate payments to bills');
  const input = parseInput(applyAllocationsSchema, raw);
  await db.$transaction(
    (tx) => allocate(tx, actor.businessId, actor.userId, input.paymentId, input.allocations),
    TX_OPTIONS,
  );
  const [payment] = await loadPayments(db, actor.businessId, { paymentIds: [input.paymentId] });
  return {
    paymentId: input.paymentId,
    unallocated: payment ? payment.unallocated.toFixed(2) : '0.00',
  };
}

export type PartySide = {
  /** Σ outstanding of open bills on this side. */
  billsOutstanding: Dec;
  /** Payments on this side not allocated to any bill (advance / on account). */
  unallocated: Dec;
  /** What is really owed on this side: bills − on-account payments (negative = advance). */
  net: Dec;
};

/** Receivable and payable of each party, from bills and payments. */
export function sidesByParty(bills: readonly Bill[], payments: readonly OpenPayment[]) {
  const out = new Map<string, Record<UdhaarSide, PartySide>>();
  const get = (partyId: string) => {
    let v = out.get(partyId);
    if (!v) {
      const blank = () => ({ billsOutstanding: ZERO, unallocated: ZERO, net: ZERO });
      v = { RECEIVABLE: blank(), PAYABLE: blank() };
      out.set(partyId, v);
    }
    return v;
  };
  for (const b of bills) {
    const s = get(b.partyId)[b.side];
    s.billsOutstanding = s.billsOutstanding.plus(b.outstanding);
  }
  for (const p of payments) {
    const s = get(p.partyId)[p.side];
    s.unallocated = s.unallocated.plus(p.unallocated);
  }
  for (const v of out.values())
    for (const side of ['RECEIVABLE', 'PAYABLE'] as const)
      v[side].net = v[side].billsOutstanding.minus(v[side].unallocated);
  return out;
}

/**
 * Checks that bill-wise udhaar adds up to every party's ledger balance. Any difference means a
 * bug (or a transaction type the bill view does not know) — reported, never hidden.
 */
export async function reconcile(db: Db, businessId: string) {
  const [bills, payments, parties] = await Promise.all([
    loadBills(db, businessId),
    loadPayments(db, businessId),
    db.party.findMany({ where: { businessId }, select: { id: true, name: true, balance: true } }),
  ]);
  const sides = sidesByParty(bills, payments);
  const mismatches = parties.flatMap((p) => {
    const s = sides.get(p.id);
    const fromBills = s ? s.RECEIVABLE.net.minus(s.PAYABLE.net) : ZERO;
    return fromBills.eq(dec(p.balance))
      ? []
      : [
          {
            partyId: p.id,
            name: p.name,
            ledger: dec(p.balance).toFixed(2),
            bills: fromBills.toFixed(2),
          },
        ];
  });
  return {
    ok: mismatches.length === 0,
    mismatches,
    totals: {
      receivable: sum([...sides.values()].map((s) => s.RECEIVABLE.net)).toFixed(2),
      payable: sum([...sides.values()].map((s) => s.PAYABLE.net)).toFixed(2),
    },
  };
}

export const billDto = (b: Bill, clock: { today: string; timezone: string }) => ({
  id: b.id,
  partyId: b.partyId,
  type: b.type,
  side: b.side,
  voucherNo: b.voucherNo,
  occurredAt: b.occurredAt.toISOString(),
  billDate: localDate(b.occurredAt, clock.timezone),
  dueDate: b.dueDate,
  paymentTermDays: b.paymentTermDays,
  totalAmount: b.totalAmount.toFixed(2),
  credit: b.credit.toFixed(2),
  allocated: b.allocated.toFixed(2),
  outstanding: b.outstanding.toFixed(2),
  status: b.outstanding.lte(0) ? 'SETTLED' : b.allocated.gt(0) ? 'PARTLY_PAID' : 'UNPAID',
  bucket: b.outstanding.gt(0) ? ageingBucket(b.dueDate, clock.today) : null,
  daysOverdue: b.outstanding.gt(0) ? daysOverdue(b.dueDate, clock.today) : null,
});

export const paymentDto = (p: OpenPayment, timezone: string) => ({
  id: p.id,
  partyId: p.partyId,
  type: p.type,
  side: p.side,
  voucherNo: p.voucherNo,
  occurredAt: p.occurredAt.toISOString(),
  date: localDate(p.occurredAt, timezone),
  amount: p.amount.toFixed(2),
  allocated: p.allocated.toFixed(2),
  unallocated: p.unallocated.toFixed(2),
});
