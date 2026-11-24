import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, previewAndPost, type Agent } from './helpers.js';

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

const chanaSale = (bori: string, paid?: string) => ({
  partyId: s.ids.parties.gupta,
  lines: [
    {
      itemId: s.ids.items.chana,
      godownId: s.ids.godowns.G1,
      quantity: bori,
      unitId: s.ids.units.bori,
      rate: '62',
      rateUnitId: s.ids.units.kg,
    },
  ],
  ...(paid && { payment: { amount: paid, mode: 'CASH' } }),
});

const stockOf = async (agent: Agent, itemId: string, godownId: string) => {
  const res = await agent.get(`/api/v1/inventory/stock?itemId=${itemId}&godownId=${godownId}`);
  return res.body.data[0].godowns[0].quantityBase as string;
};

describe('preview', () => {
  it('shows lines, totals, stock and udhaar effects without writing anything', async () => {
    const before = await db.transaction.count();
    const res = await staff.post('/api/v1/sales/preview').send(chanaSale('10', '5000'));
    expect(res.status).toBe(200);
    const p = res.body.data;
    expect(p.canPost).toBe(true);
    expect(p.transaction).toMatchObject({
      type: 'SALE',
      totalAmount: '24800.00', // 10 bori × 40 kg × ₹62
      paidAmount: '5000.00',
      creditAmount: '19800.00',
      party: { name: 'Gupta General Store', balanceBefore: '1800.00', balanceAfter: '21600.00' },
    });
    expect(p.transaction.lines[0]).toMatchObject({
      item: { name: 'Chana' },
      unit: { code: 'bori' },
      rateUnit: { code: 'kg' },
      quantity: '10.000',
      quantityBase: '400.000',
    });
    expect(p.stockEffects).toEqual([
      expect.objectContaining({
        before: '2800.000',
        change: '-400.000',
        after: '2400.000',
        baseUnit: 'kg',
      }),
    ]);
    expect(p.ledgerEffects).toEqual([
      { type: 'SALE', amount: '24800.00' },
      { type: 'PAYMENT_IN', amount: '-5000.00' },
    ]);
    expect(p.confirm.previewToken).toEqual(expect.any(String));
    expect(await db.transaction.count()).toBe(before);
  });

  it('reports insufficient stock and offers no confirmation', async () => {
    const res = await staff.post('/api/v1/sales/preview').send(chanaSale('71'));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ canPost: false, requiresOverride: true, confirm: null });
    expect(res.body.data.warnings[0]).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      available: '2800.000',
      required: '2840.000',
    });
    expect(res.body.data.warnings[0].message).toMatch(/Only 2800.000 kg of Chana in G1/);
  });

  it('returns field-level errors for missing information and invalid units', async () => {
    const missing = await staff
      .post('/api/v1/sales/preview')
      .send({ lines: [{ itemId: s.ids.items.chana }] });
    expect(missing.status).toBe(400);
    const paths = missing.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'lines.0.godownId',
        'lines.0.quantity',
        'lines.0.unitId',
        'lines.0.rate',
      ]),
    );

    const badUnit = await staff.post('/api/v1/sales/preview').send({
      ...chanaSale('1'),
      lines: [{ ...chanaSale('1').lines[0], unitId: s.ids.units.katta }],
    });
    expect(badUnit.status).toBe(400);
    expect(badUnit.body.error.message).toMatch(/Unit is not configured for item "Chana"/);
  });

  it('rejects a type the endpoint does not handle', async () => {
    const res = await staff
      .post('/api/v1/sales/preview')
      .send({ ...chanaSale('1'), type: 'PURCHASE' });
    expect(res.status).toBe(400);
  });
});

describe('confirmation', () => {
  it('posts exactly what was previewed', async () => {
    const { posted } = await previewAndPost(staff, '/sales', chanaSale('10', '5000'));
    expect(posted.status).toBe(201);
    expect(posted.headers['idempotent-replayed']).toBe('false');
    expect(posted.body.data).toMatchObject({
      type: 'SALE',
      status: 'POSTED',
      totalAmount: '24800.00',
      creditAmount: '19800.00',
    });
    expect(posted.body.data.stockMovements).toEqual([
      expect.objectContaining({
        type: 'SALE_OUT',
        quantityBase: '-400.000',
        godown: expect.objectContaining({ code: 'G1' }),
      }),
    ]);
    expect(await stockOf(staff, s.ids.items.chana, s.ids.godowns.G1)).toBe('2400.000');
  });

  it('requires a preview token, and the token must match the input', async () => {
    const noToken = await staff
      .post('/api/v1/sales')
      .set('Idempotency-Key', newKey())
      .send({ transaction: chanaSale('1') });
    expect(noToken.status).toBe(400);

    const preview = await staff.post('/api/v1/sales/preview').send(chanaSale('1'));
    const tampered = {
      ...preview.body.data.confirm,
      transaction: {
        ...preview.body.data.confirm.transaction,
        lines: [{ ...preview.body.data.confirm.transaction.lines[0], quantity: '50' }],
      },
    };
    const res = await staff.post('/api/v1/sales').set('Idempotency-Key', newKey()).send(tampered);
    expect(res.status).toBe(428);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');

    const garbage = await staff
      .post('/api/v1/sales')
      .set('Idempotency-Key', newKey())
      .send({ ...preview.body.data.confirm, previewToken: 'x'.repeat(40) });
    expect(garbage.status).toBe(428);
    expect(await db.transaction.count({ where: { type: 'SALE' } })).toBe(2); // only the seed's
  });

  it('requires an Idempotency-Key header', async () => {
    const preview = await staff.post('/api/v1/sales/preview').send(chanaSale('1'));
    const res = await staff.post('/api/v1/sales').send(preview.body.data.confirm);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Idempotency-Key/);
  });

  it('does not post twice for a repeated request', async () => {
    const { preview, posted, key } = await previewAndPost(staff, '/sales', chanaSale('5'));
    const again = await staff
      .post('/api/v1/sales')
      .set('Idempotency-Key', key)
      .send(preview.body.data.confirm);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(posted.body.data.id);
    expect(await stockOf(staff, s.ids.items.chana, s.ids.godowns.G1)).toBe('2600.000');
  });

  it('rejects an Idempotency-Key reused for a different transaction', async () => {
    const { key } = await previewAndPost(staff, '/sales', chanaSale('1'));
    const other = await staff.post('/api/v1/payments/preview').send({
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.ramesh,
      amount: '100',
      mode: 'UPI',
    });
    const res = await staff
      .post('/api/v1/payments')
      .set('Idempotency-Key', key)
      .send(other.body.data.confirm);
    expect(res.status).toBe(409);
  });

  it('re-checks stock at confirmation time', async () => {
    const preview = await staff.post('/api/v1/sales/preview').send(chanaSale('60'));
    expect(preview.body.data.canPost).toBe(true);
    // Someone else sells 20 bori in between.
    await previewAndPost(owner, '/sales', chanaSale('20'));
    const res = await staff
      .post('/api/v1/sales')
      .set('Idempotency-Key', newKey())
      .send(preview.body.data.confirm);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.body.error.details[0]).toMatchObject({
      available: '2000.000',
      required: '2400.000',
    });
  });
});

describe('negative stock override', () => {
  const override = { negativeStockOverride: { reason: 'Truck unloaded, bill pending' } };

  it('is refused for staff', async () => {
    const res = await staff.post('/api/v1/sales/preview').send({ ...chanaSale('71'), ...override });
    expect(res.status).toBe(403);
  });

  it('lets the owner post with a recorded reason', async () => {
    const { posted } = await previewAndPost(owner, '/sales', { ...chanaSale('71'), ...override });
    expect(posted.status).toBe(201);
    expect(posted.body.data).toMatchObject({
      negativeStockOverride: true,
      overrideReason: 'Truck unloaded, bill pending',
    });
    expect(await stockOf(owner, s.ids.items.chana, s.ids.godowns.G1)).toBe('-40.000');
  });
});

describe('purchases, partial payments and udhaar', () => {
  it('purchase adds stock and records what we still owe', async () => {
    const { posted } = await previewAndPost(owner, '/purchases', {
      partyId: s.ids.parties.kisanMandi,
      lines: [
        {
          itemId: s.ids.items.gehun,
          godownId: s.ids.godowns.G2,
          quantity: '2',
          unitId: s.ids.units.quintal,
          rate: '2600',
        },
      ],
      payment: { amount: '2000', mode: 'BANK' },
    });
    expect(posted.status).toBe(201);
    expect(posted.body.data).toMatchObject({
      totalAmount: '5200.00',
      paidAmount: '2000.00',
      creditAmount: '3200.00',
    });
    expect(await stockOf(owner, s.ids.items.gehun, s.ids.godowns.G2)).toBe('4200.000');
    const party = await owner.get(`/api/v1/parties/${s.ids.parties.kisanMandi}`);
    expect(party.body.data).toMatchObject({ balance: '-3200.00', balanceDirection: 'PAYABLE' });
  });

  it('tracks udhaar through sales and payments, with a statement and outstanding list', async () => {
    await previewAndPost(staff, '/sales', chanaSale('10', '5000')); // Gupta: 1,800 + 19,800
    await previewAndPost(staff, '/payments', {
      type: 'PAYMENT_IN',
      partyId: s.ids.parties.gupta,
      amount: '6600.50',
      mode: 'UPI',
    });

    const party = await staff.get(`/api/v1/parties/${s.ids.parties.gupta}`);
    expect(party.body.data.balance).toBe('14999.50');

    const ledger = await staff.get(`/api/v1/parties/${s.ids.parties.gupta}/ledger?limit=2`);
    expect(
      ledger.body.data.entries.map((e: { type: string; amount: string; balanceAfter: string }) => [
        e.type,
        e.amount,
        e.balanceAfter,
      ]),
    ).toEqual([
      ['PAYMENT_IN', '-6600.50', '14999.50'],
      ['PAYMENT_IN', '-5000.00', '21600.00'],
    ]);
    const nextPage = await staff.get(
      `/api/v1/parties/${s.ids.parties.gupta}/ledger?limit=2&cursor=${ledger.body.nextCursor}`,
    );
    expect(nextPage.body.data.entries[0]).toMatchObject({
      type: 'SALE',
      amount: '24800.00',
      balanceAfter: '26600.00',
    });

    const outstanding = await staff.get('/api/v1/ledger/outstanding?direction=RECEIVABLE');
    expect(outstanding.body.data.parties.map((p: { name: string }) => p.name)).toEqual([
      'Sharma Kirana Store',
      'Gupta General Store',
      'Bansal Traders',
      'Ramesh Kirana',
    ]);
    expect(outstanding.body.data.totalReceivable).toBe('62799.50'); // 38,050 + 14,999.50 + 7,600 + 2,150
  });

  it('payment out reduces what we owe a supplier', async () => {
    await previewAndPost(owner, '/payments', {
      type: 'PAYMENT_OUT',
      partyId: s.ids.parties.omDalMill,
      amount: '17000',
      mode: 'BANK',
    });
    const party = await owner.get(`/api/v1/parties/${s.ids.parties.omDalMill}`);
    expect(party.body.data.balance).toBe('-100000.00');
  });

  it('a credit sale without a customer is rejected', async () => {
    const { partyId: _omit, ...walkIn } = chanaSale('1');
    const res = await staff.post('/api/v1/sales/preview').send(walkIn);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/party is required/);
  });
});

describe('stock transfers', () => {
  it('moves stock between godowns with linked movements', async () => {
    const { posted } = await previewAndPost(staff, '/transfers', {
      lines: [
        {
          itemId: s.ids.items.cheeni,
          fromGodownId: s.ids.godowns.G1,
          toGodownId: s.ids.godowns.G2,
          quantity: '10',
          unitId: s.ids.units.bori,
        },
      ],
    });
    expect(posted.status).toBe(201);
    expect(
      posted.body.data.stockMovements.map((m: { type: string; quantityBase: string }) => [
        m.type,
        m.quantityBase,
      ]),
    ).toEqual([
      ['TRANSFER_OUT', '-500.000'],
      ['TRANSFER_IN', '500.000'],
    ]);
    expect(await stockOf(staff, s.ids.items.cheeni, s.ids.godowns.G1)).toBe('1250.000');
    expect(await stockOf(staff, s.ids.items.cheeni, s.ids.godowns.G2)).toBe('1750.000');
  });

  it('cannot move more than the source godown holds', async () => {
    const res = await staff.post('/api/v1/transfers/preview').send({
      lines: [
        {
          itemId: s.ids.items.chawal,
          fromGodownId: s.ids.godowns.G2,
          toGodownId: s.ids.godowns.G1,
          quantity: '101',
          unitId: s.ids.units.katta,
        },
      ],
    });
    expect(res.body.data.canPost).toBe(false);
  });
});

describe('history and voiding', () => {
  it('pages through history newest first with filters', async () => {
    const first = await owner.get('/api/v1/transactions?limit=4');
    expect(first.body.data.map((t: { voucherNo: number }) => t.voucherNo)).toEqual([11, 10, 9, 8]);
    const second = await owner.get(`/api/v1/transactions?limit=4&cursor=${first.body.nextCursor}`);
    expect(second.body.data.map((t: { voucherNo: number }) => t.voucherNo)).toEqual([7, 6, 5, 4]);

    const sales = await owner.get('/api/v1/sales');
    expect(sales.body.data.every((t: { type: string }) => t.type === 'SALE')).toBe(true);
    const sharma = await owner.get(`/api/v1/transactions?partyId=${s.ids.parties.sharma}`);
    expect(sharma.body.data.map((t: { type: string }) => t.type)).toEqual([
      'SALE',
      'OPENING_BALANCE',
    ]);
    const g2 = await owner.get(
      `/api/v1/transactions?godownId=${s.ids.godowns.G2}&type=STOCK_TRANSFER`,
    );
    expect(g2.body.data).toHaveLength(1);
    expect(g2.body.data[0].items[0]).toMatchObject({
      item: { name: 'Gehun' },
      quantity: '20.000',
      unit: 'bori',
    });

    expect((await owner.get('/api/v1/transactions?limit=500')).status).toBe(400);
    expect((await owner.get('/api/v1/transactions?cursor=garbage')).status).toBe(400);
  });

  it('shows full detail and voids by reversal (owner only)', async () => {
    const { posted } = await previewAndPost(staff, '/sales', chanaSale('10', '5000'));
    const id = posted.body.data.id as string;

    expect(
      (await staff.post(`/api/v1/transactions/${id}/void`).send({ reason: 'Wrong party' })).status,
    ).toBe(403);
    const voided = await owner
      .post(`/api/v1/transactions/${id}/void`)
      .send({ reason: 'Wrong party' });
    expect(voided.status).toBe(200);
    expect(voided.body.data).toMatchObject({ status: 'VOID', void: { reason: 'Wrong party' } });
    expect(voided.body.data.stockMovements.map((m: { type: string }) => m.type)).toEqual([
      'SALE_OUT',
      'REVERSAL',
    ]);
    expect(voided.body.data.ledgerEntries).toHaveLength(4);
    expect(await stockOf(owner, s.ids.items.chana, s.ids.godowns.G1)).toBe('2800.000');
    expect((await owner.get(`/api/v1/parties/${s.ids.parties.gupta}`)).body.data.balance).toBe(
      '1800.00',
    );

    expect(
      (await owner.post(`/api/v1/transactions/${id}/void`).send({ reason: 'again' })).status,
    ).toBe(409);
  });
});
