import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../src/lib/dbReset.js';
import { postTransaction } from '../../src/modules/posting/posting.service.js';
import {
  udhaarBills,
  udhaarOverview,
  udhaarParties,
  udhaarPartyDetail,
} from '../../src/modules/udhaar/udhaar.views.js';
import { createFixtureBusiness, type Fixture } from './fixtures.js';
import { createTestDb } from './testDb.js';

const db = createTestDb();
let f: Fixture;
/** "Today" for these tests: 29 Nov 2026, midday in India. */
const NOW = new Date('2026-11-29T06:30:00Z');

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
  await postTransaction(db, f.owner, {
    type: 'OPENING_STOCK',
    lines: [
      { itemId: f.items.chana, godownId: f.godowns.g1, quantity: '200', unitId: f.units.bori },
    ],
  });
});

afterAll(async () => {
  await db.$disconnect();
});

/** ₹2,000 per bori, on credit, with a due date. */
const sale = async (
  partyId: string,
  bori: string,
  dueDate?: string,
  occurredAt = '2026-10-01T06:00:00Z',
) =>
  (
    await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId,
      occurredAt,
      ...(dueDate && { dueDate }),
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: bori,
          unitId: f.units.bori,
          rate: '50',
          rateUnitId: f.units.kg,
        },
      ],
    })
  ).transaction;

const payIn = async (
  partyId: string,
  amount: string,
  allocations?: { billId: string; amount: string }[],
) =>
  (
    await postTransaction(db, f.owner, {
      type: 'PAYMENT_IN',
      partyId,
      amount,
      mode: 'CASH',
      occurredAt: '2026-11-20T06:00:00Z',
      ...(allocations && { allocations }),
    })
  ).transaction;

const supplierBill = async (dueDate: string) =>
  (
    await postTransaction(db, f.owner, {
      type: 'PURCHASE',
      partyId: f.parties.supplier,
      dueDate,
      lines: [
        {
          itemId: f.items.cheeni,
          godownId: f.godowns.g1,
          quantity: '1',
          unitId: f.units.bori,
          rate: '3000',
        },
      ],
    })
  ).transaction;

/** Customer: ₹2,000 not due, ₹4,000 5 days overdue (₹1,000 paid), ₹6,000 70 days overdue, ₹2,000 no due date. */
const scenario = async () => {
  await sale(f.parties.customer, '1', '2026-12-03');
  const b2 = await sale(f.parties.customer, '2', '2026-11-24');
  await sale(f.parties.customer, '3', '2026-09-20');
  await sale(f.parties.customer, '1');
  await payIn(f.parties.customer, '1000', [{ billId: b2.id, amount: '1000' }]);
  // Customer 2: due today (not overdue), with a ₹500 advance on account.
  await sale(f.parties.customer2, '1', '2026-11-29');
  await payIn(f.parties.customer2, '500');
  await supplierBill('2026-12-02');
  await supplierBill('2026-12-20');
};

describe('udhaar overview', () => {
  it('totals, overdue, due soon and ageing on what is still unpaid', async () => {
    await scenario();
    const o = await udhaarOverview(db, f.businessId, NOW);
    expect(o.today).toBe('2026-11-29');
    expect(o.receivable).toMatchObject({
      billsOutstanding: '15000.00',
      onAccount: '500.00',
      total: '14500.00',
      overdue: '9000.00', // ₹3,000 left on the 5-day bill + ₹6,000
      overdueParties: 1,
      dueSoon: '4000.00', // due today (₹2,000) and on 3 Dec (₹2,000)
      dueSoonParties: 2,
      parties: 2,
    });
    const ageing = Object.fromEntries(o.receivable.ageing.map((a) => [a.bucket, a.amount]));
    expect(ageing).toEqual({
      NOT_DUE: '4000.00',
      DAYS_1_7: '3000.00',
      DAYS_8_15: '0.00',
      DAYS_16_30: '0.00',
      DAYS_31_60: '0.00',
      DAYS_60_PLUS: '6000.00',
      NO_DUE_DATE: '2000.00',
    });
    expect(o.payable).toMatchObject({ total: '6000.00', dueSoon: '3000.00', overdue: '0.00' });
    expect(o.upcomingSupplierBills.map((b) => [b.dueDate, b.partyName])).toEqual([
      ['2026-12-02', 'Om Dal Mill'],
      ['2026-12-20', 'Om Dal Mill'],
    ]);
  });

  it('an empty business has zero everywhere', async () => {
    const o = await udhaarOverview(db, f.businessId, NOW);
    expect(o.receivable.total).toBe('0.00');
    expect(o.payable.total).toBe('0.00');
    expect(o.upcomingSupplierBills).toEqual([]);
  });
});

describe('party list', () => {
  it('lists customers with overdue, due dates, oldest bill and last payment', async () => {
    await scenario();
    const r = await udhaarParties(db, f.businessId, { side: 'RECEIVABLE' }, NOW);
    expect(r.total).toBe(2);
    expect(r.parties[0]).toMatchObject({
      name: 'Sharma Kirana',
      outstanding: '13000.00',
      overdue: '9000.00',
      openBills: 4,
      overdueBills: 2,
      noDueDateBills: 1,
      nextDueDate: '2026-12-03',
      oldestDueDate: '2026-09-20',
      oldestUnpaidBillDate: '2026-10-01',
      maxDaysOverdue: 70,
      lastPaymentDate: '2026-11-20',
    });
    expect(r.parties[1]).toMatchObject({
      name: 'Gupta Store',
      outstanding: '1500.00',
      onAccount: '500.00',
      overdue: '0.00',
      nextDueDate: '2026-11-29',
    });
  });

  it('searches, filters by bucket, sorts and paginates', async () => {
    await scenario();
    const search = await udhaarParties(db, f.businessId, { side: 'RECEIVABLE', q: 'gupta' }, NOW);
    expect(search.parties.map((p) => p.name)).toEqual(['Gupta Store']);
    const longOverdue = await udhaarParties(
      db,
      f.businessId,
      { side: 'RECEIVABLE', bucket: 'DAYS_60_PLUS' },
      NOW,
    );
    expect(longOverdue.parties.map((p) => p.name)).toEqual(['Sharma Kirana']);
    const byName = await udhaarParties(db, f.businessId, { side: 'RECEIVABLE', sort: 'name' }, NOW);
    expect(byName.parties.map((p) => p.name)).toEqual(['Gupta Store', 'Sharma Kirana']);
    const byDue = await udhaarParties(db, f.businessId, { side: 'RECEIVABLE', sort: 'due' }, NOW);
    expect(byDue.parties.map((p) => p.name)).toEqual(['Gupta Store', 'Sharma Kirana']);
    const page2 = await udhaarParties(
      db,
      f.businessId,
      { side: 'RECEIVABLE', limit: '1', page: '2' },
      NOW,
    );
    expect(page2).toMatchObject({ total: 2, page: 2 });
    expect(page2.parties.map((p) => p.name)).toEqual(['Gupta Store']);
    const suppliers = await udhaarParties(db, f.businessId, { side: 'PAYABLE' }, NOW);
    expect(suppliers.parties.map((p) => [p.name, p.outstanding])).toEqual([
      ['Om Dal Mill', '6000.00'],
    ]);
  });

  it('settled parties drop out of the list', async () => {
    const b = await sale(f.parties.customer, '1', '2026-11-01');
    await payIn(f.parties.customer, '2000', [{ billId: b.id, amount: '2000' }]);
    const r = await udhaarParties(db, f.businessId, { side: 'RECEIVABLE' }, NOW);
    expect(r.parties).toEqual([]);
  });
});

describe('ageing drill-down and party detail', () => {
  it('lists the bills of one bucket with party names', async () => {
    await scenario();
    const r = await udhaarBills(
      db,
      f.businessId,
      { side: 'RECEIVABLE', bucket: 'DAYS_1_7', open: true },
      NOW,
    );
    expect(r.bills).toHaveLength(1);
    expect(r.bills[0]).toMatchObject({
      partyName: 'Sharma Kirana',
      dueDate: '2026-11-24',
      outstanding: '3000.00',
      allocated: '1000.00',
      daysOverdue: 5,
      status: 'PARTLY_PAID',
    });
  });

  it('shows every bill with original, paid and remaining amounts and its payments', async () => {
    await scenario();
    const d = await udhaarPartyDetail(db, f.businessId, f.parties.customer, NOW);
    expect(d.party.name).toBe('Sharma Kirana');
    expect(d.party.balance).toBe('13000.00');
    expect(d.sides).toHaveLength(1);
    expect(d.sides[0]).toMatchObject({ side: 'RECEIVABLE', outstanding: '13000.00' });
    const partly = d.bills.find((b) => b.dueDate === '2026-11-24')!;
    expect(partly).toMatchObject({
      totalAmount: '4000.00',
      allocated: '1000.00',
      outstanding: '3000.00',
    });
    expect(partly.allocations).toEqual([
      expect.objectContaining({ amount: '1000.00', paymentDate: '2026-11-20', active: true }),
    ]);
    const noDue = d.bills.find((b) => b.dueDate === null)!;
    expect(noDue.bucket).toBe('NO_DUE_DATE');
    expect(d.payments).toHaveLength(1);
    expect(d.payments[0]).toMatchObject({ amount: '1000.00', unallocated: '0.00' });
  });

  it('another business cannot open the party', async () => {
    const other = await createFixtureBusiness(db, 'Other');
    await expect(udhaarPartyDetail(db, other.businessId, f.parties.customer, NOW)).rejects.toThrow(
      /not found/i,
    );
  });
});
