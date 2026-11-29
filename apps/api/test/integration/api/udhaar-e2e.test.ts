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
let today: string;

const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
  today = (await owner.get('/api/v1/udhaar/settings')).body.data.today;
});

afterAll(async () => {
  await db.$disconnect();
});

const reconciled = async () => {
  const r = await owner.get('/api/v1/udhaar/reconcile');
  expect(r.body.data.mismatches).toEqual([]);
  return r.body.data;
};

describe('udhaar end to end', () => {
  it('customer: credit sale → due date → ledger → ageing → reminder → follow-up → WhatsApp → part payment → settled', async () => {
    const verma = s.ids.parties.verma;
    // Credit terms on the party; this bill gets an agreed custom date that is already 10 days past.
    expect(
      (await owner.patch(`/api/v1/udhaar/parties/${verma}/terms`).send({ paymentTermDays: 15 }))
        .status,
    ).toBe(200);
    const termBill = await previewAndPost(staff, '/sales', {
      partyId: verma,
      lines: [
        {
          itemId: s.ids.items.chana,
          godownId: s.ids.godowns.G1,
          quantity: '1',
          unitId: s.ids.units.bori,
          rate: '2000',
        },
      ],
    });
    expect(termBill.preview.body.data.udhaar.credit).toEqual({
      dueDate: addDays(today, 15),
      paymentTermDays: 15,
    });
    const { preview, posted } = await previewAndPost(staff, '/sales', {
      partyId: verma,
      dueDate: addDays(today, -10),
      lines: [
        {
          itemId: s.ids.items.chana,
          godownId: s.ids.godowns.G1,
          quantity: '3',
          unitId: s.ids.units.bori,
          rate: '2000',
        },
      ],
    });
    expect(preview.body.data.udhaar.credit.dueDate).toBe(addDays(today, -10));
    const billId = posted.body.data.id as string;
    const voucherNo = posted.body.data.voucherNo as number;

    // Receivable and ledger.
    const list = await staff.get('/api/v1/udhaar/parties?side=RECEIVABLE&q=verma');
    expect(list.body.data.parties[0]).toMatchObject({
      name: 'Verma Provision Store',
      outstanding: '8000.00',
      overdue: '6000.00',
      maxDaysOverdue: 10,
      nextDueDate: addDays(today, 15),
    });
    const ledger = await staff.get(`/api/v1/parties/${verma}/ledger`);
    expect(ledger.body.data.entries[0]).toMatchObject({ type: 'SALE', balanceAfter: '8000.00' });

    // Ageing drill-down.
    const bucket = await staff.get('/api/v1/udhaar/bills?side=RECEIVABLE&bucket=DAYS_8_15');
    expect(bucket.body.data.bills.map((b: { id: string }) => b.id)).toEqual([billId]);

    // Reminder.
    const d1 = (await staff.get('/api/v1/udhaar/reminders')).body.data;
    const reminder = d1.overdue.find((r: { bill: { id: string } | null }) => r.bill?.id === billId);
    expect(reminder).toMatchObject({ kind: 'OVERDUE', outstandingNow: '6000.00' });

    // WhatsApp preparation (never sent).
    const draft = (
      await staff.get(`/api/v1/udhaar/whatsapp/draft?partyId=${verma}&billId=${billId}&lang=en`)
    ).body.data;
    expect(draft.message).toContain(`₹6,000 is pending on bill #${voucherNo}`);
    expect(draft.link).toMatch(/^https:\/\/wa\.me\/919876500003\?text=/);
    expect(
      (
        await staff.post('/api/v1/udhaar/whatsapp/record').send({
          partyId: verma,
          billId,
          reminderId: reminder.id,
          event: 'OPENED',
          message: draft.message,
        })
      ).status,
    ).toBe(201);

    // Follow-up: promise to pay ₹2,500 in two days.
    expect(
      (
        await staff.post('/api/v1/udhaar/reminders/follow-ups').send({
          partyId: verma,
          reminderId: reminder.id,
          action: 'PROMISED',
          channel: 'CALL',
          promisedDate: addDays(today, 2),
          promisedAmount: '2500',
        })
      ).status,
    ).toBe(201);
    const d2 = (await staff.get('/api/v1/udhaar/reminders')).body.data;
    expect(
      d2.overdue
        .concat(d2.followUpRequired)
        .some((r: { bill: { id: string } | null }) => r.bill?.id === billId),
    ).toBe(false);
    expect(d2.promised).toEqual([
      expect.objectContaining({ promisedDate: addDays(today, 2), outstandingNow: '8000.00' }),
    ]);

    // Partial payment against the bill keeps the promise.
    await previewAndPost(staff, '/payments', {
      type: 'PAYMENT_IN',
      partyId: verma,
      amount: '2500',
      mode: 'UPI',
      allocations: [{ billId, amount: '2500' }],
    });
    const detail = (await staff.get(`/api/v1/udhaar/parties/${verma}`)).body.data;
    expect(detail.bills.find((b: { id: string }) => b.id === billId)).toMatchObject({
      status: 'PARTLY_PAID',
      outstanding: '3500.00',
    });
    expect((await staff.get('/api/v1/udhaar/reminders')).body.data.promised).toEqual([]);

    // Full settlement of both bills.
    await previewAndPost(staff, '/payments', {
      type: 'PAYMENT_IN',
      partyId: verma,
      amount: '5500',
      mode: 'CASH',
      allocations: [
        { billId, amount: '3500' },
        { billId: termBill.posted.body.data.id, amount: '2000' },
      ],
    });
    const after = (await staff.get(`/api/v1/udhaar/parties/${verma}`)).body.data;
    expect(after.party.balance).toBe('0.00');
    expect(after.bills.every((b: { status: string }) => b.status === 'SETTLED')).toBe(true);
    expect(
      (await staff.get('/api/v1/udhaar/parties?side=RECEIVABLE&q=verma')).body.data.parties,
    ).toEqual([]);
    const d3 = (await staff.get('/api/v1/udhaar/reminders')).body.data;
    expect(
      [...d3.dueToday, ...d3.dueSoon, ...d3.overdue, ...d3.followUpRequired, ...d3.snoozed].some(
        (r: { party: { id: string } }) => r.party.id === verma,
      ),
    ).toBe(false);
    const history = (await staff.get(`/api/v1/udhaar/reminders/history/${verma}`)).body.data;
    expect(history.followUps.map((f: { action: string }) => f.action)).toEqual([
      'PROMISED',
      'WHATSAPP_OPENED',
    ]);
    await reconciled();
  });

  it('supplier: purchase on credit → upcoming payment → reminder → part and full payment', async () => {
    const supplier = s.ids.parties.kisanMandi;
    const { posted } = await previewAndPost(owner, '/purchases', {
      partyId: supplier,
      dueDate: addDays(today, 2),
      lines: [
        {
          itemId: s.ids.items.gehun,
          godownId: s.ids.godowns.G1,
          quantity: '10',
          unitId: s.ids.units.bori,
          rate: '1500',
        },
      ],
      payment: { amount: '5000', mode: 'UPI' },
    });
    const billId = posted.body.data.id as string;
    const overview = (await owner.get('/api/v1/udhaar/overview')).body.data;
    expect(overview.upcomingSupplierBills[0]).toMatchObject({
      id: billId,
      outstanding: '10000.00',
      partyName: 'Kisan Mandi Traders',
    });
    expect(overview.payable.dueSoon).toBe('10000.00');
    const d = (await owner.get('/api/v1/udhaar/reminders')).body.data;
    expect(d.dueSoon).toEqual([
      expect.objectContaining({
        kind: 'UPCOMING',
        side: 'PAYABLE',
        bill: expect.objectContaining({ id: billId }),
      }),
    ]);
    // WhatsApp reminders are for customers only.
    const draft = (await owner.get(`/api/v1/udhaar/whatsapp/draft?partyId=${supplier}`)).body.data;
    expect(draft.blockedReason).toBe('NOTHING_DUE');

    for (const amount of ['4000', '6000'])
      await previewAndPost(owner, '/payments', {
        type: 'PAYMENT_OUT',
        partyId: supplier,
        amount,
        mode: 'BANK',
        allocations: [{ billId, amount }],
      });
    const detail = (await owner.get(`/api/v1/udhaar/parties/${supplier}`)).body.data;
    expect(detail.bills[0]).toMatchObject({ status: 'SETTLED', outstanding: '0.00' });
    expect(detail.party.balance).toBe('0.00');
    expect((await owner.get('/api/v1/udhaar/reminders')).body.data.dueSoon).toEqual([]);
    await reconciled();
  });

  it('a voided payment reopens the bill and its reminders come back', async () => {
    const { posted } = await previewAndPost(owner, '/sales', {
      partyId: s.ids.parties.verma,
      dueDate: today,
      lines: [
        {
          itemId: s.ids.items.chana,
          godownId: s.ids.godowns.G1,
          quantity: '1',
          unitId: s.ids.units.bori,
          rate: '2000',
        },
      ],
    });
    const billId = posted.body.data.id as string;
    const pay = await previewAndPost(owner, '/payments', {
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.verma,
      amount: '2000',
      mode: 'CASH',
      allocations: [{ billId, amount: '2000' }],
    });
    expect((await owner.get('/api/v1/udhaar/reminders')).body.data.dueToday).toEqual([]);
    expect(
      (
        await owner
          .post(`/api/v1/transactions/${pay.posted.body.data.id}/void`)
          .send({ reason: 'Cash was counterfeit' })
      ).status,
    ).toBe(200);
    const d = (await owner.get('/api/v1/udhaar/reminders')).body.data;
    expect(d.dueToday.map((r: { bill: { id: string } }) => r.bill.id)).toEqual([billId]);
    // Re-applying the same (voided) payment is refused; the same pair twice gives a clear error.
    const p2 = await previewAndPost(owner, '/payments', {
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.verma,
      amount: '2000',
      mode: 'CASH',
      allocations: [{ billId, amount: '500' }],
    });
    const again = await owner
      .post('/api/v1/udhaar/allocations')
      .send({ paymentId: p2.posted.body.data.id, allocations: [{ billId, amount: '500' }] });
    expect(again.status).toBe(400);
    expect(again.body.error.message).toMatch(/already applied to bill #/);
    await reconciled();
  });
});
