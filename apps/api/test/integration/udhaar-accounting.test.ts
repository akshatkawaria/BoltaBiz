import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../src/lib/dbReset.js';
import { AppError } from '../../src/lib/errors.js';
import { postTransaction, voidTransaction } from '../../src/modules/posting/posting.service.js';
import { loadBills, loadPayments } from '../../src/modules/udhaar/openItems.js';
import {
  applyAllocations,
  billDto,
  changeDueDate,
  reconcile,
  setPartyTerms,
  updateSettings,
} from '../../src/modules/udhaar/udhaar.service.js';
import { createFixtureBusiness, type Fixture } from './fixtures.js';
import { createTestDb } from './testDb.js';

const db = createTestDb();
let f: Fixture;

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
  // 100 bori chana in G1, fully paid (so it is not a payable bill).
  await postTransaction(db, f.owner, {
    type: 'OPENING_STOCK',
    lines: [
      { itemId: f.items.chana, godownId: f.godowns.g1, quantity: '100', unitId: f.units.bori },
    ],
  });
});

afterAll(async () => {
  await db.$disconnect();
});

/** A chana sale of `bori` × 40 kg × ₹50/kg = ₹2,000 per bori. */
const sale = async (opts: {
  bori?: string;
  paid?: string;
  partyId?: string | null;
  occurredAt?: string;
  dueDate?: string;
  paymentTermDays?: number;
}) => {
  const { transaction } = await postTransaction(db, f.owner, {
    type: 'SALE',
    ...(opts.partyId !== null && { partyId: opts.partyId ?? f.parties.customer }),
    ...(opts.occurredAt && { occurredAt: opts.occurredAt }),
    ...(opts.dueDate && { dueDate: opts.dueDate }),
    ...(opts.paymentTermDays !== undefined && { paymentTermDays: opts.paymentTermDays }),
    lines: [
      {
        itemId: f.items.chana,
        godownId: f.godowns.g1,
        quantity: opts.bori ?? '1',
        unitId: f.units.bori,
        rate: '50',
        rateUnitId: f.units.kg,
      },
    ],
    ...(opts.paid && { payment: { amount: opts.paid, mode: 'CASH' } }),
  });
  return transaction;
};

const purchase = async (amountPerBori: string, bori = '1', paid?: string) =>
  (
    await postTransaction(db, f.owner, {
      type: 'PURCHASE',
      partyId: f.parties.supplier,
      lines: [
        {
          itemId: f.items.cheeni,
          godownId: f.godowns.g1,
          quantity: bori,
          unitId: f.units.bori,
          rate: amountPerBori,
        },
      ],
      ...(paid && { payment: { amount: paid, mode: 'UPI' } }),
    })
  ).transaction;

const payIn = async (
  amount: string,
  allocations?: { billId: string; amount: string }[],
  partyId = f.parties.customer,
) =>
  (
    await postTransaction(db, f.staff, {
      type: 'PAYMENT_IN',
      partyId,
      amount,
      mode: 'UPI',
      ...(allocations && { allocations }),
    })
  ).transaction;

const billOf = async (id: string) => {
  const [b] = await loadBills(db, f.businessId, { billIds: [id] });
  return b;
};
const outstanding = async (id: string) =>
  (await billOf(id))?.outstanding.toFixed(2) ?? 'not a bill';

const expectAppError = async (p: Promise<unknown>, code: string, message?: RegExp) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).code).toBe(code);
  if (message) expect((err as AppError).message).toMatch(message);
};

const expectReconciled = async () => {
  const r = await reconcile(db, f.businessId);
  expect(r.mismatches).toEqual([]);
  expect(r.ok).toBe(true);
  return r;
};

describe('which transactions are bills', () => {
  it('cash, fully paid and walk-in sales are not outstanding bills', async () => {
    const cash = await sale({ paid: '2000' });
    const walkIn = await sale({ partyId: null, paid: '2000' });
    const credit = await sale({ bori: '2', paid: '500' });
    const bills = await loadBills(db, f.businessId);
    expect(bills.map((b) => b.id)).toEqual([credit.id]);
    expect(await outstanding(cash.id)).toBe('not a bill');
    expect(await outstanding(walkIn.id)).toBe('not a bill');
    // Only the unpaid part of a part-paid bill is outstanding.
    expect(await outstanding(credit.id)).toBe('3500.00');
    await expectReconciled();
  });

  it('opening balances are bills on the side their sign says', async () => {
    await postTransaction(db, f.owner, {
      type: 'OPENING_BALANCE',
      partyId: f.parties.customer,
      amount: '1200',
      direction: 'RECEIVABLE',
    });
    await postTransaction(db, f.owner, {
      type: 'OPENING_BALANCE',
      partyId: f.parties.supplier,
      amount: '900',
      direction: 'PAYABLE',
    });
    const bills = await loadBills(db, f.businessId);
    expect(bills.map((b) => [b.type, b.side, b.outstanding.toFixed(2), b.dueDate])).toEqual([
      ['OPENING_BALANCE', 'RECEIVABLE', '1200.00', null],
      ['OPENING_BALANCE', 'PAYABLE', '900.00', null],
    ]);
    const r = await expectReconciled();
    expect(r.totals).toEqual({ receivable: '1200.00', payable: '900.00' });
  });
});

describe('due dates', () => {
  it('without any term, a credit bill has no due date (never invented)', async () => {
    const b = await sale({ bori: '1' });
    expect(b.dueDate).toBeNull();
    expect((await billOf(b.id))!.dueDate).toBeNull();
    expect(
      billDto((await billOf(b.id))!, { today: '2030-01-01', timezone: 'Asia/Kolkata' }).bucket,
    ).toBe('NO_DUE_DATE');
  });

  it('priority: date on the bill > term on the bill > party term > business default', async () => {
    const occurredAt = '2026-11-10T06:00:00Z'; // 10 Nov in India
    await updateSettings(db, f.owner, { defaultPaymentTermDays: 30 });
    expect((await billOf((await sale({ occurredAt })).id))!.dueDate).toBe('2026-12-10');
    await setPartyTerms(db, f.owner, f.parties.customer, { paymentTermDays: 15 });
    expect((await billOf((await sale({ occurredAt })).id))!.dueDate).toBe('2026-11-25');
    expect((await billOf((await sale({ occurredAt, paymentTermDays: 7 })).id))!.dueDate).toBe(
      '2026-11-17',
    );
    const immediate = await billOf((await sale({ occurredAt, paymentTermDays: 0 })).id);
    expect(immediate!.dueDate).toBe('2026-11-10');
    expect(immediate!.paymentTermDays).toBe(0);
    const custom = await billOf(
      (await sale({ occurredAt, paymentTermDays: 7, dueDate: '2027-01-05' })).id,
    );
    expect(custom!.dueDate).toBe('2027-01-05');
    expect(custom!.paymentTermDays).toBeNull();
    // Another party without its own term falls back to the business default.
    expect(
      (await billOf((await sale({ occurredAt, partyId: f.parties.customer2 })).id))!.dueDate,
    ).toBe('2026-12-10');
  });

  it('a term counts from the business-local date, not the UTC date', async () => {
    await updateSettings(db, f.owner, { defaultPaymentTermDays: 7 });
    // 20:00 UTC on 31 Jan is 01:30 on 1 Feb in India.
    const b = await sale({ occurredAt: '2026-01-31T20:00:00Z' });
    expect((await billOf(b.id))!.dueDate).toBe('2026-02-08');
    await updateSettings(db, f.owner, { timezone: 'Europe/London' });
    const b2 = await sale({ occurredAt: '2026-01-31T20:00:00Z' });
    expect((await billOf(b2.id))!.dueDate).toBe('2026-02-07');
  });

  it('cash sales never get a due date even with a default term', async () => {
    await updateSettings(db, f.owner, { defaultPaymentTermDays: 15 });
    const cash = await sale({ paid: '2000' });
    expect(cash.dueDate).toBeNull();
    expect(cash.paymentTermDays).toBeNull();
  });

  it('changing a due date is owner-only and audited; settings and terms are owner-only', async () => {
    const b = await sale({});
    await expectAppError(
      changeDueDate(db, f.staff, b.id, { dueDate: '2026-12-01', reason: 'asked' }),
      'FORBIDDEN',
    );
    await expectAppError(updateSettings(db, f.staff, { defaultPaymentTermDays: 7 }), 'FORBIDDEN');
    await expectAppError(
      setPartyTerms(db, f.staff, f.parties.customer, { paymentTermDays: 7 }),
      'FORBIDDEN',
    );
    await changeDueDate(db, f.owner, b.id, { dueDate: '2026-12-01', reason: 'Agreed on call' });
    await changeDueDate(db, f.owner, b.id, { dueDate: null, reason: 'Not agreed after all' });
    expect((await billOf(b.id))!.dueDate).toBeNull();
    const history = await db.dueDateChange.findMany({
      where: { transactionId: b.id },
      orderBy: { changedAt: 'asc' },
    });
    expect(
      history.map((h) => [
        h.oldDueDate?.toISOString().slice(0, 10) ?? null,
        h.newDueDate?.toISOString().slice(0, 10) ?? null,
        h.reason,
        h.changedById,
      ]),
    ).toEqual([
      [null, '2026-12-01', 'Agreed on call', f.owner.userId],
      ['2026-12-01', null, 'Not agreed after all', f.owner.userId],
    ]);
    // The audit trail cannot be edited or deleted.
    await expect(db.dueDateChange.deleteMany({ where: { transactionId: b.id } })).rejects.toThrow();
  });

  it('due dates cannot be set on cash sales, payments, voided bills or other businesses’ bills', async () => {
    const cash = await sale({ paid: '2000' });
    const pay = await payIn('100');
    const voided = await sale({});
    await voidTransaction(db, f.owner, { transactionId: voided.id, reason: 'Wrong party' });
    const other = await createFixtureBusiness(db, 'Other Traders');
    for (const id of [cash.id, pay.id, voided.id])
      await expectAppError(
        changeDueDate(db, f.owner, id, { dueDate: '2026-12-01', reason: 'test' }),
        'NOT_FOUND',
      );
    const mine = await sale({});
    await expectAppError(
      changeDueDate(db, other.owner, mine.id, { dueDate: '2026-12-01', reason: 'test' }),
      'NOT_FOUND',
    );
    await expectAppError(
      setPartyTerms(db, other.owner, f.parties.customer, { paymentTermDays: 7 }),
      'NOT_FOUND',
    );
  });

  it('a due date in the input is validated', async () => {
    await expectAppError(sale({ dueDate: '2026-02-30' }), 'VALIDATION_ERROR');
    await expectAppError(sale({ paymentTermDays: 400 }), 'VALIDATION_ERROR');
    await expectAppError(
      updateSettings(db, f.owner, { timezone: 'Mars/Olympus' }),
      'VALIDATION_ERROR',
    );
  });
});

describe('payments against bills', () => {
  it('partial, then multiple payments settle one bill', async () => {
    const b = await sale({ bori: '3' }); // ₹6,000
    await payIn('1000', [{ billId: b.id, amount: '1000' }]);
    expect((await billOf(b.id))!.outstanding.toFixed(2)).toBe('5000.00');
    await payIn('2500', [{ billId: b.id, amount: '2500' }]);
    await payIn('2500', [{ billId: b.id, amount: '2500' }]);
    const bill = await billOf(b.id);
    expect(bill!.outstanding.toFixed(2)).toBe('0.00');
    expect(billDto(bill!, { today: '2026-11-29', timezone: 'Asia/Kolkata' })).toMatchObject({
      status: 'SETTLED',
      bucket: null,
    });
    expect(await loadBills(db, f.businessId, { openOnly: true })).toEqual([]);
    await expectReconciled();
  });

  it('one payment across several bills, with the rest kept as an advance', async () => {
    const b1 = await sale({ bori: '1' }); // ₹2,000
    const b2 = await sale({ bori: '2' }); // ₹4,000
    const p = await payIn('7000', [
      { billId: b1.id, amount: '2000' },
      { billId: b2.id, amount: '4000' },
    ]);
    expect(await outstanding(b1.id)).toBe('0.00');
    expect(await outstanding(b2.id)).toBe('0.00');
    const [pay] = await loadPayments(db, f.businessId, { paymentIds: [p.id] });
    expect(pay!.unallocated.toFixed(2)).toBe('1000.00');
    const balance = (await db.party.findUniqueOrThrow({ where: { id: f.parties.customer } }))
      .balance;
    expect(balance.toFixed(2)).toBe('-1000.00'); // advance: we owe them ₹1,000
    // The advance is later applied to a new bill by the owner.
    const b3 = await sale({ bori: '1' });
    await applyAllocations(db, f.owner, {
      paymentId: p.id,
      allocations: [{ billId: b3.id, amount: '1000' }],
    });
    expect(await outstanding(b3.id)).toBe('1000.00');
    await expectReconciled();
  });

  it('unallocated payments stay on account; nothing is matched silently', async () => {
    const b = await sale({ bori: '1' });
    const p = await payIn('500');
    expect(await outstanding(b.id)).toBe('2000.00');
    const [pay] = await loadPayments(db, f.businessId, { paymentIds: [p.id] });
    expect(pay!.unallocated.toFixed(2)).toBe('500.00');
    const r = await expectReconciled();
    expect(r.totals.receivable).toBe('1500.00');
  });

  it('rejects over-allocation, wrong party, wrong side, other businesses and non-payments', async () => {
    const b = await sale({ bori: '1' }); // ₹2,000
    const other = await sale({ bori: '1', partyId: f.parties.customer2 });
    const payable = await purchase('1000');
    await expectAppError(
      payIn('3000', [{ billId: b.id, amount: '2500' }]),
      'VALIDATION_ERROR',
      /Only ₹2000\.00 is left/,
    );
    await expectAppError(
      payIn('500', [{ billId: b.id, amount: '600' }]),
      'VALIDATION_ERROR',
      /of this payment/,
    );
    await expectAppError(
      payIn('500', [{ billId: other.id, amount: '500' }]),
      'VALIDATION_ERROR',
      /another party/,
    );
    await expectAppError(
      postTransaction(db, f.owner, {
        type: 'PAYMENT_OUT',
        partyId: f.parties.customer,
        amount: '100',
        mode: 'CASH',
        allocations: [{ billId: b.id, amount: '100' }],
      }),
      'VALIDATION_ERROR',
      /cannot settle/,
    );
    await expectAppError(payIn('100', [{ billId: payable.id, amount: '100' }]), 'VALIDATION_ERROR');
    await expectAppError(
      payIn('100', [
        { billId: b.id, amount: '50' },
        { billId: b.id, amount: '50' },
      ]),
      'VALIDATION_ERROR',
    );
    const elsewhere = await createFixtureBusiness(db, 'Elsewhere');
    await expectAppError(
      postTransaction(db, elsewhere.owner, {
        type: 'PAYMENT_IN',
        partyId: elsewhere.parties.customer,
        amount: '100',
        mode: 'UPI',
        allocations: [{ billId: b.id, amount: '100' }],
      }),
      'VALIDATION_ERROR',
    );
    // A failed allocation posts nothing: the payment is rolled back with it.
    expect(await db.transaction.count({ where: { type: 'PAYMENT_IN' } })).toBe(0);
    expect(await outstanding(b.id)).toBe('2000.00');
    // A bill (not a payment) cannot be allocated.
    await expectAppError(
      applyAllocations(db, f.owner, {
        paymentId: other.id,
        allocations: [{ billId: b.id, amount: '1' }],
      }),
      'VALIDATION_ERROR',
    );
    // Applying on-account money is owner-only.
    const p = await payIn('100');
    await expectAppError(
      applyAllocations(db, f.staff, {
        paymentId: p.id,
        allocations: [{ billId: b.id, amount: '100' }],
      }),
      'FORBIDDEN',
    );
    await expectReconciled();
  });

  it('applying more than is left on account is rejected', async () => {
    const b = await sale({ bori: '2' });
    const p = await payIn('1000', [{ billId: b.id, amount: '600' }]);
    await expectAppError(
      applyAllocations(db, f.owner, {
        paymentId: p.id,
        allocations: [{ billId: b.id, amount: '500' }],
      }),
      'VALIDATION_ERROR',
      /Only ₹400\.00 of this payment/,
    );
  });

  it('concurrent allocations cannot over-settle one bill', async () => {
    const b = await sale({ bori: '1' }); // ₹2,000
    const p1 = await payIn('1500');
    const p2 = await payIn('1500');
    const results = await Promise.allSettled([
      applyAllocations(db, f.owner, {
        paymentId: p1.id,
        allocations: [{ billId: b.id, amount: '1500' }],
      }),
      applyAllocations(db, f.owner, {
        paymentId: p2.id,
        allocations: [{ billId: b.id, amount: '1500' }],
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await outstanding(b.id)).toBe('500.00');
    await expectReconciled();
  });

  it('an idempotent replay of a payment does not allocate twice', async () => {
    const b = await sale({ bori: '1' });
    const input = {
      type: 'PAYMENT_IN' as const,
      partyId: f.parties.customer,
      amount: '800',
      mode: 'UPI' as const,
      idempotencyKey: 'pay-once-12345',
      allocations: [{ billId: b.id, amount: '800' }],
    };
    const first = await postTransaction(db, f.owner, input);
    const again = await postTransaction(db, f.owner, input);
    expect(again.replayed).toBe(true);
    expect(again.transaction.id).toBe(first.transaction.id);
    expect(await db.paymentAllocation.count()).toBe(1);
    expect(await outstanding(b.id)).toBe('1200.00');
  });

  it('supplier payments settle purchases (payables)', async () => {
    const p1 = await purchase('3000', '2', '1000'); // ₹6,000, ₹1,000 paid at the counter
    expect(await outstanding(p1.id)).toBe('5000.00');
    expect((await billOf(p1.id))!.side).toBe('PAYABLE');
    await postTransaction(db, f.owner, {
      type: 'PAYMENT_OUT',
      partyId: f.parties.supplier,
      amount: '2000',
      mode: 'BANK',
      allocations: [{ billId: p1.id, amount: '2000' }],
    });
    expect(await outstanding(p1.id)).toBe('3000.00');
    const r = await expectReconciled();
    expect(r.totals.payable).toBe('3000.00');
  });
});

describe('voids keep bills and payments consistent', () => {
  it('voiding a payment reopens the bills it settled', async () => {
    const b = await sale({ bori: '1' });
    const p = await payIn('2000', [{ billId: b.id, amount: '2000' }]);
    expect(await outstanding(b.id)).toBe('0.00');
    await voidTransaction(db, f.owner, { transactionId: p.id, reason: 'Cheque bounced' });
    expect(await outstanding(b.id)).toBe('2000.00');
    // The allocation history is kept; it just no longer counts.
    expect(await db.paymentAllocation.count()).toBe(1);
    await expectReconciled();
  });

  it('voiding a bill (e.g. goods returned) returns its payments to on account', async () => {
    const b = await sale({ bori: '1' });
    const p = await payIn('1500', [{ billId: b.id, amount: '1500' }]);
    await voidTransaction(db, f.owner, { transactionId: b.id, reason: 'Goods returned' });
    expect(await outstanding(b.id)).toBe('not a bill');
    const [pay] = await loadPayments(db, f.businessId, { paymentIds: [p.id] });
    expect(pay!.unallocated.toFixed(2)).toBe('1500.00');
    // That money can then be applied to another bill.
    const b2 = await sale({ bori: '1' });
    await applyAllocations(db, f.owner, {
      paymentId: p.id,
      allocations: [{ billId: b2.id, amount: '1500' }],
    });
    expect(await outstanding(b2.id)).toBe('500.00');
    await expectReconciled();
  });

  it('allocations cannot be applied to a voided bill or from a voided payment', async () => {
    const b = await sale({ bori: '1' });
    const p = await payIn('500');
    await voidTransaction(db, f.owner, { transactionId: b.id, reason: 'Entered twice' });
    await expectAppError(
      applyAllocations(db, f.owner, {
        paymentId: p.id,
        allocations: [{ billId: b.id, amount: '500' }],
      }),
      'VALIDATION_ERROR',
    );
    const b2 = await sale({ bori: '1' });
    await voidTransaction(db, f.owner, { transactionId: p.id, reason: 'Entered twice' });
    await expectAppError(
      applyAllocations(db, f.owner, {
        paymentId: p.id,
        allocations: [{ billId: b2.id, amount: '500' }],
      }),
      'VALIDATION_ERROR',
    );
  });

  it('allocations are append-only', async () => {
    const b = await sale({ bori: '1' });
    await payIn('500', [{ billId: b.id, amount: '500' }]);
    await expect(db.paymentAllocation.updateMany({ data: { amount: '1' } })).rejects.toThrow();
    await expect(db.paymentAllocation.deleteMany({})).rejects.toThrow();
  });
});

describe('businesses are isolated', () => {
  it('bills, payments and reconciliation only see their own business', async () => {
    await sale({ bori: '1' });
    const other = await createFixtureBusiness(db, 'Other Traders');
    expect(await loadBills(db, other.businessId)).toEqual([]);
    expect(await loadPayments(db, other.businessId)).toEqual([]);
    const r = await reconcile(db, other.businessId);
    expect(r).toMatchObject({ ok: true, totals: { receivable: '0.00', payable: '0.00' } });
  });
});

describe('a BOTH party has a receivable and a payable side', () => {
  it('reconciles when it is both customer and supplier', async () => {
    const both = await db.party.create({
      data: { businessId: f.businessId, name: 'Bansal Traders', type: 'BOTH' },
    });
    await sale({ bori: '2', partyId: both.id }); // they owe ₹4,000
    await postTransaction(db, f.owner, {
      type: 'PURCHASE',
      partyId: both.id,
      lines: [
        {
          itemId: f.items.cheeni,
          godownId: f.godowns.g1,
          quantity: '1',
          unitId: f.units.bori,
          rate: '1500',
        },
      ],
    }); // we owe ₹1,500
    const r = await expectReconciled();
    expect(r.totals).toEqual({ receivable: '4000.00', payable: '1500.00' });
    expect((await db.party.findUniqueOrThrow({ where: { id: both.id } })).balance.toFixed(2)).toBe(
      '2500.00',
    );
  });
});
