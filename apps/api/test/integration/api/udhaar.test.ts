import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, type Agent } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);
let s: DemoSeedResult;
let owner: Agent;
let staff: Agent;

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
});

afterAll(async () => {
  await db.$disconnect();
});

const creditSale = (bori: string, extra: object = {}) => ({
  partyId: s.ids.parties.verma,
  lines: [
    {
      itemId: s.ids.items.chana,
      godownId: s.ids.godowns.G1,
      quantity: bori,
      unitId: s.ids.units.bori,
      rate: '50',
      rateUnitId: s.ids.units.kg,
    },
  ],
  ...extra,
});

describe('udhaar API', () => {
  it('requires a session', async () => {
    const res = await (await import('supertest')).default(app).get('/api/v1/udhaar/bills');
    expect(res.status).toBe(401);
  });

  it('the seeded demo reconciles bill-wise with every party balance', async () => {
    const res = await owner.get('/api/v1/udhaar/reconcile');
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(true);
    const outstanding = await owner.get('/api/v1/ledger/outstanding');
    expect(res.body.data.totals.receivable).toBe(outstanding.body.data.totalReceivable);
    expect(res.body.data.totals.payable).toBe(outstanding.body.data.totalPayable);
  });

  it('preview shows the due date a credit sale will get, then posts it', async () => {
    expect(
      (await owner.patch('/api/v1/udhaar/settings').send({ defaultPaymentTermDays: 15 })).status,
    ).toBe(200);
    const { preview, posted } = await previewAndPost(staff, '/sales', creditSale('1'));
    expect(preview.body.data.udhaar.credit.paymentTermDays).toBe(15);
    expect(preview.body.data.udhaar.credit.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(posted.status).toBe(201);
    const bills = await owner.get(`/api/v1/udhaar/bills?partyId=${s.ids.parties.verma}`);
    expect(bills.body.data.bills).toHaveLength(1);
    expect(bills.body.data.bills[0]).toMatchObject({
      dueDate: preview.body.data.udhaar.credit.dueDate,
      outstanding: '2000.00',
      status: 'UNPAID',
      bucket: 'NOT_DUE',
    });
  });

  it('a payment with allocations is previewed bill by bill and settles them', async () => {
    const { posted } = await previewAndPost(
      owner,
      '/sales',
      creditSale('2', { dueDate: '2026-12-01' }),
    );
    const billId = posted.body.data.id as string;
    const pay = {
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.verma,
      amount: '5000',
      mode: 'UPI',
      allocations: [{ billId, amount: '4000' }],
    };
    const { preview, posted: paid } = await previewAndPost(staff, '/payments', pay);
    expect(preview.body.data.udhaar.allocations).toEqual([
      {
        billId,
        voucherNo: posted.body.data.voucherNo,
        dueDate: '2026-12-01',
        amount: '4000.00',
        outstandingBefore: '4000.00',
        outstandingAfter: '0.00',
      },
    ]);
    expect(preview.body.data.udhaar.onAccount).toBe('1000.00');
    expect(paid.status).toBe(201);
    const open = await owner.get(`/api/v1/udhaar/bills?partyId=${s.ids.parties.verma}`);
    expect(open.body.data.bills).toEqual([]);
    const onAccount = await owner.get(`/api/v1/udhaar/on-account?partyId=${s.ids.parties.verma}`);
    expect(onAccount.body.data).toHaveLength(1);
    expect(onAccount.body.data[0]).toMatchObject({ unallocated: '1000.00', suggested: [] });
    expect((await owner.get('/api/v1/udhaar/reconcile')).body.data.ok).toBe(true);
  });

  it('preview rejects an allocation larger than the bill', async () => {
    const { posted } = await previewAndPost(owner, '/sales', creditSale('1'));
    const res = await staff.post('/api/v1/payments/preview').send({
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.verma,
      amount: '5000',
      mode: 'UPI',
      allocations: [{ billId: posted.body.data.id, amount: '2500' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Only ₹2000\.00 is left/);
  });

  it('suggests (oldest first) how on-account money could settle bills; owner applies it', async () => {
    // Gupta: opening ₹4,800 and a ₹3,000 payment on account.
    const onAccount = await owner.get(`/api/v1/udhaar/on-account?partyId=${s.ids.parties.gupta}`);
    expect(onAccount.body.data).toHaveLength(1);
    const p = onAccount.body.data[0];
    expect(p).toMatchObject({ unallocated: '3000.00' });
    expect(p.suggested).toHaveLength(1);
    expect(p.suggested[0].amount).toBe('3000.00');
    // Staff cannot apply; the owner can.
    const body = { paymentId: p.id, allocations: p.suggested };
    expect((await staff.post('/api/v1/udhaar/allocations').send(body)).status).toBe(403);
    const applied = await owner.post('/api/v1/udhaar/allocations').send(body);
    expect(applied.status).toBe(201);
    expect(applied.body.data.unallocated).toBe('0.00');
    const bills = await owner.get(`/api/v1/udhaar/bills?partyId=${s.ids.parties.gupta}`);
    expect(bills.body.data.bills[0]).toMatchObject({
      outstanding: '1800.00',
      status: 'PARTLY_PAID',
    });
    // Applying it twice is rejected (nothing left / same pair).
    expect(
      (await owner.post('/api/v1/udhaar/allocations').send(body)).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await owner.get('/api/v1/udhaar/reconcile')).body.data.ok).toBe(true);
  });

  it('due date change: owner only, audited, visible in history', async () => {
    const { posted } = await previewAndPost(owner, '/sales', creditSale('1'));
    const id = posted.body.data.id as string;
    const body = { dueDate: '2026-12-15', reason: 'Customer asked for time' };
    expect((await staff.patch(`/api/v1/udhaar/bills/${id}/due-date`).send(body)).status).toBe(403);
    const res = await owner.patch(`/api/v1/udhaar/bills/${id}/due-date`).send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dueDate: '2026-12-15', previous: null });
    const history = await owner.get(`/api/v1/udhaar/bills/${id}/due-date-history`);
    expect(history.body.data).toEqual([
      expect.objectContaining({
        oldDueDate: null,
        newDueDate: '2026-12-15',
        reason: 'Customer asked for time',
        changedBy: DEMO.owner.name,
      }),
    ]);
    // The bill's financial fields are still guarded: void it, and its due date cannot change.
    await owner.post(`/api/v1/transactions/${id}/void`).send({ reason: 'Wrong entry' });
    expect((await owner.patch(`/api/v1/udhaar/bills/${id}/due-date`).send(body)).status).toBe(404);
  });

  it('party terms and settings are owner-only and validated', async () => {
    const terms = `/api/v1/udhaar/parties/${s.ids.parties.verma}/terms`;
    expect((await staff.patch(terms).send({ paymentTermDays: 7 })).status).toBe(403);
    expect((await owner.patch(terms).send({ paymentTermDays: 7 })).status).toBe(200);
    expect((await owner.patch(terms).send({ paymentTermDays: -1 })).status).toBe(400);
    expect((await owner.patch('/api/v1/udhaar/settings').send({})).status).toBe(400);
    expect(
      (await owner.patch('/api/v1/udhaar/settings').send({ timezone: 'Nowhere/City' })).status,
    ).toBe(400);
    const settings = await staff.get('/api/v1/udhaar/settings');
    expect(settings.body.data).toMatchObject({
      timezone: 'Asia/Kolkata',
      defaultPaymentTermDays: null,
    });
    const { preview } = await previewAndPost(staff, '/sales', creditSale('1'));
    expect(preview.body.data.udhaar.credit.paymentTermDays).toBe(7);
  });

  it('overview, party list, party detail and ageing drill-down over HTTP', async () => {
    const overview = await staff.get('/api/v1/udhaar/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.data.receivable.ageing).toHaveLength(7);
    // Seeded opening balances have no due date: never invented.
    expect(
      overview.body.data.receivable.ageing.find(
        (a: { bucket: string }) => a.bucket === 'NO_DUE_DATE',
      ).amount,
    ).toBe(overview.body.data.receivable.billsOutstanding);
    const list = await staff.get('/api/v1/udhaar/parties?side=RECEIVABLE&sort=name&limit=2');
    expect(list.status).toBe(200);
    expect(list.body.data.parties).toHaveLength(2);
    expect(list.body.data.total).toBeGreaterThan(2);
    const detail = await staff.get(`/api/v1/udhaar/parties/${s.ids.parties.gupta}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.sides[0]).toMatchObject({
      outstanding: '1800.00',
      onAccount: '3000.00',
    });
    const bucket = await staff.get('/api/v1/udhaar/bills?side=PAYABLE&bucket=NO_DUE_DATE');
    expect(bucket.body.data.bills.map((b: { partyName: string }) => b.partyName)).toContain(
      'Om Dal Mill',
    );
    expect((await staff.get('/api/v1/udhaar/parties?side=SIDEWAYS')).status).toBe(400);
    expect((await staff.get('/api/v1/udhaar/parties/not-a-real-id')).status).toBeGreaterThanOrEqual(
      400,
    );
  });
});
