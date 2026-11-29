import type { ParsedTransactionInput } from '@boltabiz/shared';
import { localDate, resolveDueDate } from '../../domain/businessDate.js';
import { dec } from '../../domain/decimal.js';
import type { PostingPlan } from '../../domain/posting.js';
import type { Db } from '../../lib/prisma.js';
import { checkAllocations, loadBills } from './openItems.js';

/**
 * What a transaction will do to bill-wise udhaar, shown in the preview before posting: the due
 * date a credit bill will get, and how a payment will settle bills (validated exactly as at
 * posting time, which re-checks under row locks).
 */
export async function previewUdhaar(
  db: Db,
  businessId: string,
  input: ParsedTransactionInput,
  plan: Pick<PostingPlan, 'partyId' | 'totalAmount' | 'paidAmount'>,
  party: { paymentTermDays: number | null } | null,
) {
  const business = await db.business.findUniqueOrThrow({
    where: { id: businessId },
    select: { timezone: true, defaultPaymentTermDays: true },
  });
  let credit: { dueDate: string | null; paymentTermDays: number | null } | null = null;
  if (
    (input.type === 'SALE' || input.type === 'PURCHASE') &&
    plan.partyId &&
    plan.totalAmount.gt(plan.paidAmount)
  ) {
    const terms = resolveDueDate({
      billDate: localDate(input.occurredAt ?? new Date(), business.timezone),
      dueDate: input.dueDate,
      billTermDays: input.paymentTermDays,
      partyTermDays: party?.paymentTermDays ?? null,
      businessTermDays: business.defaultPaymentTermDays,
    });
    credit = { dueDate: terms.dueDate, paymentTermDays: terms.termDays };
  }

  let allocations: {
    billId: string;
    voucherNo: number;
    dueDate: string | null;
    amount: string;
    outstandingBefore: string;
    outstandingAfter: string;
  }[] = [];
  let onAccount: string | null = null;
  if ((input.type === 'PAYMENT_IN' || input.type === 'PAYMENT_OUT') && plan.partyId) {
    const list = input.allocations ?? [];
    const bills = list.length
      ? await loadBills(db, businessId, { billIds: list.map((a) => a.billId) })
      : [];
    const amount = dec(input.amount);
    const { lines, total } = checkAllocations(
      {
        partyId: plan.partyId,
        side: input.type === 'PAYMENT_IN' ? 'RECEIVABLE' : 'PAYABLE',
        unallocated: amount,
      },
      bills,
      list,
    );
    allocations = lines.map((l) => ({
      billId: l.bill.id,
      voucherNo: l.bill.voucherNo,
      dueDate: l.bill.dueDate,
      amount: l.amount.toFixed(2),
      outstandingBefore: l.bill.outstanding.toFixed(2),
      outstandingAfter: l.after.toFixed(2),
    }));
    onAccount = amount.minus(total).toFixed(2);
  }
  return { credit, allocations, onAccount };
}
