import { aiExtractionSchema, type AiExtraction } from '@boltabiz/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { assertOnlyDemoData, verifyDemoFigures } from '../../../src/seed/demoSafety.js';
import { createFixtureBusiness } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, type Agent } from './helpers.js';

// The complete demo sequence through the HTTP API, in order, sharing one database state.
// Gemini is replaced by the answers it actually gave for these commands (no quota used).

const PURCHASE =
  'Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.';
const SALE = 'Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.';
const TRANSFER = 'Godown 1 se 20 bori chana Godown 2 mein transfer karo.';
const COUNT = 'chana 48 bori aur cheeni 34 bori gin liya';

const line = (o: Record<string, unknown>) => ({
  item: 'chana',
  quantity: null,
  unit: 'bori',
  unitSize: null,
  rate: null,
  rateUnit: null,
  amount: null,
  godown: null,
  toGodown: null,
  ...o,
});
const NO_PAYMENT = { status: 'NOT_MENTIONED', amount: null, mode: null };
const RECORDED: Record<string, unknown> = {
  [PURCHASE]: {
    intent: 'PURCHASE',
    party: 'Sharma ji',
    lines: [
      line({
        quantity: '50',
        unitSize: { quantity: '50', unit: 'kilo' },
        rate: '4200',
        rateUnit: 'quintal',
        godown: 'Godown 2',
      }),
    ],
    totalAmount: null,
    payment: NO_PAYMENT,
    unclear: [],
  },
  [SALE]: {
    intent: 'SALE',
    party: 'Gupta Traders',
    lines: [line({ quantity: '10' })],
    totalAmount: '25000',
    payment: { status: 'PARTIAL', amount: '2000', mode: 'CASH' },
    unclear: [],
  },
  [TRANSFER]: {
    intent: 'STOCK_TRANSFER',
    party: null,
    lines: [line({ quantity: '20', godown: 'Godown 1', toGodown: 'Godown 2' })],
    totalAmount: null,
    payment: NO_PAYMENT,
    unclear: [],
  },
  [COUNT]: {
    intent: 'STOCK_COUNT',
    party: null,
    lines: [line({ quantity: '48' }), line({ item: 'cheeni', quantity: '34' })],
    totalAmount: null,
    payment: NO_PAYMENT,
    unclear: [],
  },
};
const extractor: TransactionExtractor = {
  async extract(text: string): Promise<AiExtraction> {
    if (!RECORDED[text]) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return aiExtractionSchema.parse(RECORDED[text]);
  },
};

const db = createTestDb();
const app = buildApp(db, { extractor });
let s: DemoSeedResult;
let owner: Agent;
let staff: Agent;

beforeAll(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const stock = async (agent: Agent, item: string, godown: string) => {
  const rows = (await agent.get('/api/v1/inventory/stock')).body.data as {
    item: { name: string };
    godowns: { godown: { code: string }; quantityBase: string }[];
  }[];
  return rows.find((r) => r.item.name === item)!.godowns.find((g) => g.godown.code === godown)!
    .quantityBase;
};
const party = async (agent: Agent, id: string) =>
  (await agent.get(`/api/v1/parties/${id}`)).body.data.balance as string;

/** Speak → (answer questions) → preview → confirm, exactly as the UI does. */
async function voicePost(agent: Agent, text: string, answers?: object) {
  let res = await agent.post('/api/v1/voice/interpret').send({ text });
  if (answers) {
    expect(res.body.data.status).toBe('NEEDS_CLARIFICATION');
    res = await agent
      .post('/api/v1/voice/interpret')
      .send({ text, extraction: res.body.data.extraction, answers });
  }
  expect(res.body.data.status, JSON.stringify(res.body)).toBe('READY');
  const key = newKey();
  const posted = await agent
    .post('/api/v1/transactions')
    .set('Idempotency-Key', key)
    .send(res.body.data.preview.confirm);
  expect(posted.status).toBe(201);
  // A double tap / network retry must not post twice.
  const again = await agent
    .post('/api/v1/transactions')
    .set('Idempotency-Key', key)
    .send(res.body.data.preview.confirm);
  expect(again.status).toBe(200);
  expect(again.body.data.id).toBe(posted.body.data.id);
  return { preview: res.body.data.preview, posted: posted.body.data };
}

describe('demo sequence', () => {
  it('1. demo login, dashboard and godown inventory', async () => {
    expect((await request(app).get('/api/v1/auth/demo-accounts')).body.data).toHaveLength(2);
    owner = await loginAs(app, DEMO.owner.phone);
    staff = await loginAs(app, DEMO.staff.phone);
    expect((await owner.get('/api/v1/dashboard/summary')).status).toBe(200);
    expect(await stock(owner, 'Chana', 'G1')).toBe('2800.000');
    expect(await stock(owner, 'Chana', 'G2')).toBe('600.000');
  });

  it('2. voice purchase: preview, then stock rises only after confirmation', async () => {
    const before = await stock(owner, 'Chana', 'G2');
    const { preview, posted } = await voicePost(owner, PURCHASE);
    expect(before).toBe('600.000');
    expect(preview.transaction).toMatchObject({
      type: 'PURCHASE',
      totalAmount: '105000.00',
      creditAmount: '105000.00',
    });
    expect(posted.voucherNo).toBe(12);
    expect(await stock(owner, 'Chana', 'G2')).toBe('3100.000');
    expect(await party(owner, s.ids.parties.sharmaAnaj)).toBe('-105000.00');
  });

  it('3. voice sale with partial payment updates udhaar (staff can sell)', async () => {
    const { preview } = await voicePost(staff, SALE, { lines: [{ godownId: s.ids.godowns.G1 }] });
    expect(preview.transaction).toMatchObject({
      totalAmount: '25000.00',
      paidAmount: '2000.00',
      creditAmount: '23000.00',
    });
    expect(await party(owner, s.ids.parties.guptaTraders)).toBe('23000.00');
    const outstanding = (await owner.get('/api/v1/ledger/outstanding?direction=RECEIVABLE')).body
      .data;
    expect(outstanding.parties.map((p: { name: string }) => p.name)).toContain('Gupta Traders');
    expect(await stock(owner, 'Chana', 'G1')).toBe('2400.000');
  });

  it('4. voice stock transfer between godowns', async () => {
    await voicePost(staff, TRANSFER);
    expect(await stock(owner, 'Chana', 'G1')).toBe('1600.000');
    expect(await stock(owner, 'Chana', 'G2')).toBe('3900.000');
  });

  let auditId = '';
  it('5. physical stock audit with a voice count and a manual count', async () => {
    const created = await staff.post('/api/v1/audits').send({ godownId: s.ids.godowns.G1 });
    auditId = created.body.data.id;
    const voice = (
      await staff
        .post('/api/v1/voice/interpret')
        .send({ text: COUNT, context: { godownId: s.ids.godowns.G1 } })
    ).body.data;
    expect(voice.status).toBe('STOCK_COUNT');
    await staff.put(`/api/v1/audits/${auditId}/counts`).send({
      source: 'VOICE',
      voiceText: COUNT,
      lines: voice.stockCount.map(
        (l: { item: { id: string }; unitId: string; counted: string }) => ({
          itemId: l.item.id,
          unitId: l.unitId,
          quantity: l.counted,
        }),
      ),
    });
    const manual = await staff.put(`/api/v1/audits/${auditId}/counts`).send({
      lines: [{ itemId: s.ids.items.gehun, quantity: '50', unitId: s.ids.units.quintal }],
    });
    // After the sale and transfer G1 holds 1,600 kg chana = 40 bori: counting 48 is +8 bori.
    // Cheeni 35 → 34 bori is short; gehun 5,000 kg = 50 quintal matches.
    expect(manual.body.data.summary).toEqual({ counted: 3, matched: 1, short: 1, excess: 1 });
    const chana = manual.body.data.lines.find(
      (l: { item: { name: string } }) => l.item.name === 'Chana',
    );
    expect(chana.status).toBe('EXCESS');
  });

  it('6. owner-approved reconciliation (staff cannot approve)', async () => {
    expect((await staff.post(`/api/v1/audits/${auditId}/approve`).send({})).status).toBe(403);
    const view = (await owner.get(`/api/v1/audits/${auditId}`)).body.data;
    const reasons = view.lines
      .filter((l: { status: string }) => l.status !== 'MATCH')
      .map((l: { item: { id: string } }) => ({
        itemId: l.item.id,
        reason: 'Ginti ke baad sahi kiya',
      }));
    const approved = await owner.post(`/api/v1/audits/${auditId}/approve`).send({ reasons });
    expect(approved.status).toBe(200);
    expect(approved.body.data.adjustmentTransaction.voucherNo).toBe(15);
    expect((await owner.post(`/api/v1/audits/${auditId}/approve`).send({ reasons })).status).toBe(
      409,
    );
    expect(await stock(owner, 'Chana', 'G1')).toBe('1920.000'); // 48 bori × 40 kg
  });

  it('7. final transaction and audit history; dashboard equals the database', async () => {
    const history = (await owner.get('/api/v1/transactions?limit=4')).body.data.map(
      (t: { voucherNo: number; type: string }) => [t.voucherNo, t.type],
    );
    expect(history).toEqual([
      [15, 'STOCK_ADJUSTMENT'],
      [14, 'STOCK_TRANSFER'],
      [13, 'SALE'],
      [12, 'PURCHASE'],
    ]);
    const audits = (await owner.get('/api/v1/audits')).body.data;
    expect(audits[0]).toMatchObject({ status: 'APPROVED', counted: 3 });
    expect(await db.transaction.count()).toBe(15); // nothing duplicated by the retries
    expect(await verifyDemoFigures(db, s.businessId)).toEqual([]);
  });
});

describe('demo reset safety', () => {
  it('allows resetting a database that holds only the demo business', async () => {
    await expect(assertOnlyDemoData(db)).resolves.toBeUndefined();
  });

  it('refuses to reset a database containing any other business', async () => {
    await createFixtureBusiness(db, 'Real Customer Traders');
    await expect(assertOnlyDemoData(db)).rejects.toThrow(/Refusing to reset/);
  });
});
