import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, type Agent } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);
let s: DemoSeedResult;
let owner: Agent;

// A fixed future business day, so the dashboard sees only what this test posts.
const DAY = '2030-01-15';
const at = (hhmmIst: string) => new Date(`${DAY}T${hhmmIst}:00+05:30`).toISOString();

beforeAll(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  owner = await loginAs(app, DEMO.owner.phone);

  // Sale ₹24,800 (₹5,000 cash), sale ₹10,750 (₹10,750 UPI), purchase ₹99,000 (₹40,000 bank),
  // payment in ₹1,000 cash, payment out ₹5,000 UPI, and a sale that is then voided.
  const sale = (bori: string, rate: string, item: string, payment?: object, time = '10:00') => ({
    partyId: s.ids.parties.sharma,
    occurredAt: at(time),
    lines: [
      { itemId: item, godownId: s.ids.godowns.G1, quantity: bori, unitId: s.ids.units.bori, rate },
    ],
    ...(payment && { payment }),
  });
  await previewAndPost(
    owner,
    '/sales',
    sale('10', '2480', s.ids.items.chana, { amount: '5000', mode: 'CASH' }),
  );
  await previewAndPost(
    owner,
    '/sales',
    sale('5', '2150', s.ids.items.cheeni, { amount: '10750', mode: 'UPI' }, '11:00'),
  );
  await previewAndPost(owner, '/purchases', {
    partyId: s.ids.parties.omDalMill,
    occurredAt: at('12:00'),
    lines: [
      {
        itemId: s.ids.items.toor,
        godownId: s.ids.godowns.G1,
        quantity: '30',
        unitId: s.ids.units.bori,
        rate: '3300',
      },
    ],
    payment: { amount: '40000', mode: 'BANK' },
  });
  await previewAndPost(owner, '/payments', {
    type: 'PAYMENT_IN',
    partyId: s.ids.parties.gupta,
    amount: '1000',
    mode: 'CASH',
    occurredAt: at('13:00'),
  });
  await previewAndPost(owner, '/payments', {
    type: 'PAYMENT_OUT',
    partyId: s.ids.parties.omDalMill,
    amount: '5000',
    mode: 'UPI',
    occurredAt: at('14:00'),
  });
  const { posted } = await previewAndPost(
    owner,
    '/sales',
    sale('1', '2480', s.ids.items.chana, undefined, '15:00'),
  );
  await owner
    .post(`/api/v1/transactions/${posted.body.data.id}/void`)
    .send({ reason: 'Entered twice' });
  // Late evening in India is still the same business day.
  await previewAndPost(owner, '/payments', {
    type: 'PAYMENT_IN',
    partyId: s.ids.parties.ramesh,
    amount: '150',
    mode: 'CASH',
    occurredAt: at('23:30'),
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('inventory', () => {
  it('shows stock per product and godown in base and bag units', async () => {
    const res = await owner.get(`/api/v1/inventory/stock?itemId=${s.ids.items.chana}`);
    expect(res.status).toBe(200);
    const chana = res.body.data[0];
    expect(chana).toMatchObject({ item: { name: 'Chana' }, baseUnit: 'kg', totalBase: '3000.000' });
    expect(chana.totalInUnits).toEqual([
      { unit: 'bori', quantity: '75.000', packages: { whole: '75', rest: '0', restUnit: 'kg' } },
      { unit: 'quintal', quantity: '30.000', packages: null },
    ]);
    expect(
      chana.godowns.map((g: { godown: { code: string }; quantityBase: string }) => [
        g.godown.code,
        g.quantityBase,
      ]),
    ).toEqual([
      ['G1', '2400.000'],
      ['G2', '600.000'],
    ]);
  });

  it('lists the stock card with linked transactions, newest first, paginated', async () => {
    const first = await owner.get(
      `/api/v1/inventory/movements?itemId=${s.ids.items.chana}&godownId=${s.ids.godowns.G1}&limit=2`,
    );
    expect(first.status).toBe(200);
    expect(first.body.data.map((m: { type: string }) => m.type)).toEqual(['SALE_OUT', 'SALE_OUT']);
    // Ordered by when stock moved: the 2030 sales first; the void's reversal is dated today.
    expect(first.body.data[0].transaction).toMatchObject({ type: 'SALE', status: 'VOID' });
    const rest = await owner.get(
      `/api/v1/inventory/movements?itemId=${s.ids.items.chana}&godownId=${s.ids.godowns.G1}&limit=50&cursor=${first.body.nextCursor}`,
    );
    expect(rest.body.data.map((m: { type: string }) => m.type)).toEqual([
      'REVERSAL',
      'SALE_OUT',
      'OPENING',
    ]);
    expect(rest.body.nextCursor).toBeNull();
  });
});

describe('dashboard summary', () => {
  it('summarises the business day, excluding voided transactions', async () => {
    const res = await owner.get(`/api/v1/dashboard/summary?date=${DAY}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.date).toBe(DAY);
    expect(d.sales).toEqual({
      count: 2,
      total: '35550.00',
      receivedAtSale: '15750.00',
      onCredit: '19800.00',
    });
    expect(d.purchases).toEqual({
      count: 1,
      total: '99000.00',
      paidAtPurchase: '40000.00',
      onCredit: '59000.00',
    });
    expect(d.payments).toEqual({
      receivedCount: 2,
      received: '1150.00',
      paidCount: 1,
      paid: '5000.00',
    });
    expect(d.moneyIn).toEqual({
      total: '16900.00',
      byMode: { CASH: '6150.00', UPI: '10750.00', BANK: '0.00' },
    });
    expect(d.moneyOut).toEqual({
      total: '45000.00',
      byMode: { CASH: '0.00', UPI: '5000.00', BANK: '40000.00' },
    });
  });

  it('includes outstanding totals, stock by godown and recent transactions', async () => {
    const d = (await owner.get(`/api/v1/dashboard/summary?date=${DAY}`)).body.data;
    // Sharma 38,050 + 19,800; Gupta 1,800 − 1,000; Ramesh 2,150 − 150; Bansal 7,600
    expect(d.outstanding).toMatchObject({ totalReceivable: '68250.00', receivableParties: 4 });
    // Om Dal Mill 1,17,000 + 59,000 − 5,000
    expect(d.outstanding).toMatchObject({ totalPayable: '171000.00', payableParties: 1 });
    expect(d.stock.godowns.map((g: { godown: { code: string } }) => g.godown.code)).toEqual([
      'G1',
      'G2',
    ]);
    expect(d.stock.negativeStock).toEqual([]);
    expect(d.recentTransactions).toHaveLength(5);
    expect(d.recentTransactions[0]).toMatchObject({
      type: 'PAYMENT_IN',
      party: { name: 'Ramesh Kirana' },
    });
  });

  it('is empty for a day with no activity and validates the date', async () => {
    const quiet = (await owner.get('/api/v1/dashboard/summary?date=2030-01-16')).body.data;
    expect(quiet.sales).toEqual({
      count: 0,
      total: '0.00',
      receivedAtSale: '0.00',
      onCredit: '0.00',
    });
    expect((await owner.get('/api/v1/dashboard/summary?date=15-01-2030')).status).toBe(400);
  });
});

describe('bags are never shown as a fraction', () => {
  it('splits part bags into whole bags + kg everywhere stock is shown, losing nothing', async () => {
    // 690 kg of chana (40 kg bori) in G2 = 17.25 bori → 17 bori + 10 kg.
    await db.stockBalance.updateMany({
      where: { itemId: s.ids.items.chana, godownId: s.ids.godowns.G2 },
      data: { quantity: '690' },
    });
    const res = await owner.get(`/api/v1/inventory/stock?itemId=${s.ids.items.chana}`);
    const g2 = res.body.data[0].godowns.find(
      (g: { godown: { code: string } }) => g.godown.code === 'G2',
    );
    expect(g2.quantityBase).toBe('690.000');
    expect(g2.inUnits[0]).toEqual({
      unit: 'bori',
      quantity: '17.250',
      packages: { whole: '17', rest: '10', restUnit: 'kg' },
    });
  });
});
