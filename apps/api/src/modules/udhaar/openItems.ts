import type { UdhaarSide } from '@boltabiz/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { dateOnly } from '../../domain/businessDate.js';
import { dec, type Dec, ZERO } from '../../domain/decimal.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import type { Tx } from '../posting/posting.service.js';

type Reader = Db | Tx;

/**
 * Bill-wise udhaar, computed from posted transactions on every read (never cached):
 *
 * - a bill is a POSTED sale/purchase with a party and an unpaid part (total − paid at the
 *   counter), or a POSTED opening balance; its side follows its ledger sign;
 * - a bill's outstanding = unpaid part − allocations from POSTED payments;
 * - a payment's unallocated (on-account) amount = amount − allocations to POSTED bills.
 *
 * These always reconcile with the ledger balance:
 *   balance = Σ receivable outstanding − Σ payable outstanding − unallocated in + unallocated out
 */
export type Bill = {
  id: string;
  partyId: string;
  type: 'SALE' | 'PURCHASE' | 'OPENING_BALANCE';
  side: UdhaarSide;
  voucherNo: number;
  occurredAt: Date;
  dueDate: string | null;
  paymentTermDays: number | null;
  totalAmount: Dec;
  /** What was unpaid when the bill was made (total − paid at the counter). */
  credit: Dec;
  allocated: Dec;
  outstanding: Dec;
};

export type OpenPayment = {
  id: string;
  partyId: string;
  type: 'PAYMENT_IN' | 'PAYMENT_OUT';
  side: UdhaarSide;
  voucherNo: number;
  occurredAt: Date;
  amount: Dec;
  allocated: Dec;
  unallocated: Dec;
};

type BillRow = {
  id: string;
  partyId: string;
  type: Bill['type'];
  voucherNo: number;
  occurredAt: Date;
  dueDate: Date | null;
  paymentTermDays: number | null;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  openingSign: number | null;
  allocated: Prisma.Decimal;
};

/** Bills of a business (optionally some parties, optionally only those still open). */
export async function loadBills(
  db: Reader,
  businessId: string,
  opts: { partyIds?: string[]; billIds?: string[]; openOnly?: boolean } = {},
): Promise<Bill[]> {
  const rows = await db.$queryRaw<BillRow[]>`
    SELECT t."id", t."partyId", t."type"::text AS "type", t."voucherNo", t."occurredAt",
           t."dueDate", t."paymentTermDays", t."totalAmount", t."paidAmount",
           (SELECT sign(le."amount")::int FROM "ledger_entries" le
             WHERE le."businessId" = t."businessId" AND le."transactionId" = t."id"
               AND le."type" = 'OPENING_BALANCE' LIMIT 1) AS "openingSign",
           COALESCE((SELECT SUM(a."amount") FROM "payment_allocations" a
             JOIN "transactions" p ON p."businessId" = a."businessId" AND p."id" = a."paymentId"
             WHERE a."businessId" = t."businessId" AND a."billId" = t."id" AND p."status" = 'POSTED'), 0)
             AS "allocated"
      FROM "transactions" t
     WHERE t."businessId" = ${businessId}
       AND t."status" = 'POSTED'
       AND t."partyId" IS NOT NULL
       AND ((t."type" IN ('SALE', 'PURCHASE') AND t."totalAmount" > t."paidAmount")
            OR t."type" = 'OPENING_BALANCE')
       ${opts.partyIds ? Prisma.sql`AND t."partyId" IN (${Prisma.join(opts.partyIds.length ? opts.partyIds : [''])})` : Prisma.empty}
       ${opts.billIds ? Prisma.sql`AND t."id" IN (${Prisma.join(opts.billIds.length ? opts.billIds : [''])})` : Prisma.empty}
     ORDER BY t."occurredAt" ASC, t."voucherNo" ASC`;
  const bills = rows.map((r): Bill => {
    const credit =
      r.type === 'OPENING_BALANCE'
        ? dec(r.totalAmount)
        : dec(r.totalAmount).minus(dec(r.paidAmount));
    const side: UdhaarSide =
      r.type === 'SALE'
        ? 'RECEIVABLE'
        : r.type === 'PURCHASE'
          ? 'PAYABLE'
          : (r.openingSign ?? 1) > 0
            ? 'RECEIVABLE'
            : 'PAYABLE';
    const allocated = dec(r.allocated);
    return {
      id: r.id,
      partyId: r.partyId,
      type: r.type,
      side,
      voucherNo: r.voucherNo,
      occurredAt: r.occurredAt,
      dueDate: dateOnly(r.dueDate),
      paymentTermDays: r.paymentTermDays,
      totalAmount: dec(r.totalAmount),
      credit,
      allocated,
      outstanding: credit.minus(allocated),
    };
  });
  return opts.openOnly ? bills.filter((b) => b.outstanding.gt(0)) : bills;
}

type PaymentRow = {
  id: string;
  partyId: string;
  type: OpenPayment['type'];
  voucherNo: number;
  occurredAt: Date;
  totalAmount: Prisma.Decimal;
  allocated: Prisma.Decimal;
};

/** Posted payments with what is still unallocated (advance / on account). */
export async function loadPayments(
  db: Reader,
  businessId: string,
  opts: { partyIds?: string[]; paymentIds?: string[] } = {},
): Promise<OpenPayment[]> {
  const rows = await db.$queryRaw<PaymentRow[]>`
    SELECT p."id", p."partyId", p."type"::text AS "type", p."voucherNo", p."occurredAt", p."totalAmount",
           COALESCE((SELECT SUM(a."amount") FROM "payment_allocations" a
             JOIN "transactions" b ON b."businessId" = a."businessId" AND b."id" = a."billId"
             WHERE a."businessId" = p."businessId" AND a."paymentId" = p."id" AND b."status" = 'POSTED'), 0)
             AS "allocated"
      FROM "transactions" p
     WHERE p."businessId" = ${businessId}
       AND p."status" = 'POSTED'
       AND p."type" IN ('PAYMENT_IN', 'PAYMENT_OUT')
       ${opts.partyIds ? Prisma.sql`AND p."partyId" IN (${Prisma.join(opts.partyIds.length ? opts.partyIds : [''])})` : Prisma.empty}
       ${opts.paymentIds ? Prisma.sql`AND p."id" IN (${Prisma.join(opts.paymentIds.length ? opts.paymentIds : [''])})` : Prisma.empty}
     ORDER BY p."occurredAt" ASC, p."voucherNo" ASC`;
  return rows.map((r) => {
    const amount = dec(r.totalAmount);
    const allocated = dec(r.allocated);
    return {
      id: r.id,
      partyId: r.partyId,
      type: r.type,
      side: r.type === 'PAYMENT_IN' ? 'RECEIVABLE' : 'PAYABLE',
      voucherNo: r.voucherNo,
      occurredAt: r.occurredAt,
      amount,
      allocated,
      unallocated: amount.minus(allocated),
    };
  });
}

/**
 * Allocates (part of) a payment to open bills, inside the caller's database transaction. The
 * bills and the payment are locked first, so two payments can never over-allocate one bill.
 * Every allocation must be: a POSTED bill of the same party and side, no more than is left on
 * it, and in total no more than is left unallocated on the payment.
 */
export async function allocate(
  tx: Tx,
  businessId: string,
  userId: string,
  paymentId: string,
  allocations: readonly { billId: string; amount: string }[],
): Promise<void> {
  if (allocations.length === 0) return;
  const ids = [paymentId, ...allocations.map((a) => a.billId)];
  await tx.$queryRaw`SELECT "id" FROM "transactions" WHERE "businessId" = ${businessId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
  const [payment] = await loadPayments(tx, businessId, { paymentIds: [paymentId] });
  if (!payment)
    throw new AppError('VALIDATION_ERROR', 'Only a posted payment can be allocated to bills');
  const bills = await loadBills(tx, businessId, { billIds: allocations.map((a) => a.billId) });
  checkAllocations(payment, bills, allocations);
  // Allocation rows are append-only, one per payment and bill: a second part of the same
  // payment cannot be added to a bill it already settles.
  const existing = await tx.paymentAllocation.findFirst({
    where: { businessId, paymentId, billId: { in: allocations.map((a) => a.billId) } },
    include: { bill: { select: { voucherNo: true } } },
  });
  if (existing)
    throw new AppError(
      'VALIDATION_ERROR',
      `This payment is already applied to bill #${existing.bill.voucherNo}`,
      { billId: existing.billId },
    );
  await tx.paymentAllocation.createMany({
    data: allocations.map((a) => ({
      businessId,
      paymentId,
      billId: a.billId,
      amount: dec(a.amount).toFixed(2),
      createdById: userId,
    })),
  });
}

/**
 * Validates a split of a payment over bills (pure; used by preview and by `allocate` under
 * lock). Returns each bill's outstanding before and after.
 */
export function checkAllocations(
  payment: Pick<OpenPayment, 'partyId' | 'side' | 'unallocated'>,
  bills: readonly Bill[],
  allocations: readonly { billId: string; amount: string }[],
) {
  const byId = new Map(bills.map((b) => [b.id, b]));
  let total = ZERO;
  const out = allocations.map((a) => {
    const bill = byId.get(a.billId);
    if (!bill)
      throw new AppError(
        'VALIDATION_ERROR',
        'A bill to settle is not an open bill of this business',
        { billId: a.billId },
      );
    if (bill.partyId !== payment.partyId)
      throw new AppError('VALIDATION_ERROR', `Bill #${bill.voucherNo} belongs to another party`, {
        billId: a.billId,
      });
    if (bill.side !== payment.side)
      throw new AppError(
        'VALIDATION_ERROR',
        `Bill #${bill.voucherNo} is ${bill.side === 'RECEIVABLE' ? 'a receivable' : 'a payable'}; this payment cannot settle it`,
        { billId: a.billId },
      );
    const amount = dec(a.amount);
    if (amount.gt(bill.outstanding))
      throw new AppError(
        'VALIDATION_ERROR',
        `Only ₹${bill.outstanding.toFixed(2)} is left on bill #${bill.voucherNo}`,
        { billId: a.billId, outstanding: bill.outstanding.toFixed(2) },
      );
    total = total.plus(amount);
    return { bill, amount, after: bill.outstanding.minus(amount) };
  });
  if (total.gt(payment.unallocated))
    throw new AppError(
      'VALIDATION_ERROR',
      `Only ₹${payment.unallocated.toFixed(2)} of this payment is left to allocate`,
      { unallocated: payment.unallocated.toFixed(2) },
    );
  return { lines: out, total };
}

/** Oldest-due first, then oldest bill: how a payment would settle bills if the user agrees. */
export function suggestAllocations(
  bills: readonly Bill[],
  amount: Dec,
): { billId: string; amount: string }[] {
  const open = bills
    .filter((b) => b.outstanding.gt(0))
    .sort(
      (a, b) =>
        (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31') ||
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        a.voucherNo - b.voucherNo,
    );
  const out: { billId: string; amount: string }[] = [];
  let left = amount;
  for (const b of open) {
    if (left.lte(0)) break;
    const take = left.lt(b.outstanding) ? left : b.outstanding;
    out.push({ billId: b.id, amount: take.toFixed(2) });
    left = left.minus(take);
  }
  return out;
}
