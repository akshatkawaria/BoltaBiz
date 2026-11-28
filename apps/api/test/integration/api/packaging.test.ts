import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, type Agent } from './helpers.js';

/**
 * The owner's command that exposed repeated questions: buy 5 bori chawal into Godown 1, sell 3
 * to Advik and 1 to Akshat, both paid cash, "net profit batao".
 */
const COMMAND =
  'सूरज नाम के बंदे से मैंने आज 5 बोरी चावल खरीदे, ₹2,400 per बोरी। पांचों बोरी मैंने godown 1 में रखवाए हैं। उसमें से तीन बोरी मैंने Advik को बेचे हैं 2,600 के price में and एक बोरी मैंने Akshat को बेची है 3,000 के price में। उन दोनों ने मेरे को पूरा payment cash में किया है। मेरे को बताओ, मेरा कितना net profit हुआ and सारे transactions को record कर दो।';
const line = (over: object) => ({
  item: 'चावल',
  quantity: '1',
  unit: 'बोरी',
  unitSize: null,
  rate: null,
  rateUnit: null,
  amount: null,
  godown: null,
  toGodown: null,
  allocations: null,
  ...over,
});
/** What the AI reads from it: the sales' godown and the bori weight are not said. */
const READ: AiPlan = aiPlanSchema.parse({
  operations: [
    {
      intent: 'PURCHASE',
      party: 'सूरज',
      lines: [line({ quantity: '5', rate: '2400', rateUnit: 'बोरी', godown: 'godown 1' })],
      totalAmount: null,
      payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
    },
    {
      intent: 'SALE',
      party: 'Advik',
      lines: [line({ quantity: '3', rate: '2600' })],
      totalAmount: null,
      payment: { status: 'FULL', amount: null, mode: 'CASH' },
    },
    {
      intent: 'SALE',
      party: 'Akshat',
      lines: [line({ quantity: '1', rate: '3000' })],
      totalAmount: null,
      payment: { status: 'FULL', amount: null, mode: 'CASH' },
    },
  ],
  question: 'PROFIT',
  unclear: [],
});

class Recorded implements TransactionExtractor {
  async extract(text: string) {
    if (text !== COMMAND) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return READ;
  }
}

const db = createTestDb();
let owner: Agent;
let staff: Agent;
let ids: { kg: string; bori: string; g1: string; g2: string };
beforeEach(async () => {
  await resetAllData(db);
  await seedDemo(db);
  const app = buildApp(db, { extractor: new Recorded() });
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
  const units = (await owner.get('/api/v1/units')).body.data as { id: string; code: string }[];
  const godowns = (await owner.get('/api/v1/godowns')).body.data as { id: string; code: string }[];
  ids = {
    kg: units.find((u) => u.code === 'kg')!.id,
    bori: units.find((u) => u.code === 'bori')!.id,
    g1: godowns.find((g) => g.code === 'G1')!.id,
    g2: godowns.find((g) => g.code === 'G2')!.id,
  };
});
afterAll(async () => {
  await db.$disconnect();
});

const addChawal = async (sizes: string[]) => {
  const res = await owner.post('/api/v1/items').send({
    name: 'Chawal',
    nameHi: 'चावल',
    baseUnitId: ids.kg,
    units: sizes.slice(0, 1).map((factor) => ({ unitId: ids.bori, factor })),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (const factor of sizes.slice(1)) {
    const more = await owner
      .post(`/api/v1/items/${res.body.data.id}/units`)
      .send({ unitId: ids.bori, factor });
    expect(more.status, JSON.stringify(more.body)).toBe(201);
  }
  return res.body.data.id as string;
};
type Q = {
  field: string;
  reason: string;
  operationIndex: number;
  lineIndex?: number;
  appliesTo?: { operationIndex: number; lineIndex: number }[];
};
const interpret = async (answers?: object) => {
  const res = await owner.post('/api/v1/voice/interpret').send({
    text: COMMAND,
    ...(answers && { extraction: READ, answers }),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const asks = (d: { clarifications: Q[] }) =>
  d.clarifications.map((c) => `${c.operationIndex}:${c.field}:${c.reason}`);
/** New parties for all three, and the sale godowns (one or one per sale). */
const answers = (advik: string, akshat: string, size?: string) => ({
  operations: [
    { newParty: true, ...(size && { lines: [{ unitSize: size }] }) },
    { newParty: true, lines: [{ godownId: advik }] },
    { newParty: true, lines: [{ godownId: akshat }] },
  ],
});
const confirmTwice = async (confirm: object) => {
  const key = newKey();
  const first = await owner.post('/api/v1/plans').set('Idempotency-Key', key).send(confirm);
  const again = await owner.post('/api/v1/plans').set('Idempotency-Key', key).send(confirm);
  return { first, again };
};

describe('the exact command, with Chawal set up as 50 kg per bori', () => {
  it('asks only who the new parties are and ONE question for both sales’ godown', async () => {
    await addChawal(['50']);
    const d = await interpret();
    expect(d.status).toBe('NEEDS_CLARIFICATION');
    expect(asks(d).filter((a) => !a.includes(':party:'))).toEqual(['1:godown:MISSING']);
    const godown = d.clarifications.find((c: Q) => c.field === 'godown');
    expect(godown.appliesTo).toEqual([
      { operationIndex: 1, lineIndex: 0, party: 'Advik' },
      { operationIndex: 2, lineIndex: 0, party: 'Akshat' },
    ]);
    expect(asks(d).some((a) => a.includes('unit'))).toBe(false);
  });

  it('previews the full plan in bori and kg, gross profit ₹1,200, then posts once', async () => {
    await addChawal(['50']);
    const d = await interpret(answers(ids.g1, ids.g1));
    expect(d.status, JSON.stringify(d.clarifications)).toBe('READY');
    const plan = d.plan;
    expect(plan.canPost).toBe(true);
    const rows = plan.operations.map(
      (o: {
        type: string;
        party: { name: string };
        totalAmount: string;
        lines: {
          quantity: string;
          unit: { code: string };
          unitSize: string;
          quantityBase: string;
          rate: string;
          rateUnit: { code: string };
          godown: { code: string };
        }[];
      }) => {
        const l = o.lines[0]!;
        return [
          o.type,
          o.party.name,
          `${l.quantity} ${l.unit.code}`,
          l.unitSize,
          `${l.rate}/${l.rateUnit.code}`,
          o.totalAmount,
          l.godown.code,
          l.quantityBase,
        ];
      },
    );
    expect(rows).toEqual([
      ['PURCHASE', 'Suraj', '5.000 bori', '50.000', '2400.00/bori', '12000.00', 'G1', '250.000'],
      ['SALE', 'Advik', '3.000 bori', '50.000', '2600.00/bori', '7800.00', 'G1', '150.000'],
      ['SALE', 'Akshat', '1.000 bori', '50.000', '3000.00/bori', '3000.00', 'G1', '50.000'],
    ]);
    expect(plan.summary).toMatchObject({
      purchases: '12000.00',
      sales: '10800.00',
      costOfGoodsSold: '9600.00',
      grossProfit: '1200.00',
      cashReceived: '10800.00',
      udhaarGiven: '0.00',
    });
    const chawal = plan.stockEffects.find(
      (s: { item: { name: string } }) => s.item.name === 'Chawal',
    );
    expect(chawal).toMatchObject({ before: '0.000', after: '50.000' });

    const { first, again } = await confirmTwice(plan.confirm);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(again.status).toBe(200);
    expect(
      await db.transaction.count({
        where: {
          notes: null,
          type: { in: ['PURCHASE', 'SALE'] },
          party: { name: { in: ['Suraj', 'Advik', 'Akshat'] } },
        },
      }),
    ).toBe(3);
    const lines = await db.transactionLine.findMany({ where: { item: { name: 'Chawal' } } });
    expect(
      lines.map((l) => [
        l.quantity.toString(),
        l.unitFactor?.toString(),
        l.quantityBase.toString(),
      ]),
    ).toEqual([
      ['5', '50', '250'],
      ['3', '50', '150'],
      ['1', '50', '50'],
    ]);
  });

  it('blocks confirmation when one godown lacks the stock (Akshat from G2)', async () => {
    await addChawal(['50']);
    const d = await interpret(answers(ids.g1, ids.g2));
    expect(d.status).toBe('READY');
    expect(d.plan.canPost).toBe(false);
    expect(d.plan.operations[2].warnings.map((w: { code: string }) => w.code)).toEqual([
      'INSUFFICIENT_STOCK',
    ]);
  });
});

describe('the same command when the bori weight of Chawal is not set up', () => {
  it('asks the weight ONCE, offers to save it, and saves only when the owner says so', async () => {
    const itemId = await addChawal([]);
    const d = await interpret();
    expect(asks(d).filter((a) => !a.includes(':party:'))).toEqual([
      '0:unitSize:MISSING',
      '1:godown:MISSING',
    ]);
    const done = await interpret(answers(ids.g1, ids.g1, '50'));
    expect(done.status, JSON.stringify(done.clarifications)).toBe('READY');
    expect(done.plan.summary).toMatchObject({ grossProfit: '1200.00', costOfGoodsSold: '9600.00' });
    expect(done.newSizes).toMatchObject([
      { item: { id: itemId }, unit: { code: 'bori' }, factor: '50' },
    ]);
    const { first } = await confirmTwice(done.plan.confirm);
    expect(first.status).toBe(201);
    // Posting did not touch the product.
    expect(await db.itemUnit.count({ where: { itemId, unitId: ids.bori } })).toBe(0);
    const saved = await owner
      .post(`/api/v1/items/${itemId}/units`)
      .send({ unitId: ids.bori, factor: '50' });
    expect(saved.status).toBe(201);
    expect(await interpret().then(asks)).not.toContain('0:unitSize:MISSING');
  });

  it('two set-up sizes: asks which, and uses the answer for every step', async () => {
    await addChawal(['50', '30']);
    const d = await interpret();
    const q = d.clarifications.find((c: Q) => c.field === 'unitSize');
    expect(q.reason).toBe('AMBIGUOUS');
    expect(q.options.map((o: { id: string }) => o.id)).toEqual(['50', '30']);
    const done = await interpret(answers(ids.g1, ids.g1, '30'));
    expect(
      done.plan.operations.map(
        (o: { lines: { quantityBase: string }[] }) => o.lines[0]!.quantityBase,
      ),
    ).toEqual(['150.000', '90.000', '30.000']);
  });
});

describe('package sizes in product set-up', () => {
  it('keeps several sizes of one unit, one default; only the owner changes them', async () => {
    const itemId = await addChawal(['50', '30']);
    const item = (await owner.get(`/api/v1/items/${itemId}`)).body.data;
    const bori = (list: { code: string; factor: string; isDefault: boolean }[]) =>
      list.filter((u) => u.code === 'bori').map((u) => `${u.factor}${u.isDefault ? '*' : ''}`);
    expect(bori(item.sizes)).toEqual(['30', '50*']);
    expect(bori(item.units)).toEqual(['50*']);

    const thirty = item.sizes.find((u: { factor: string }) => u.factor === '30');
    const fifty = item.sizes.find((u: { factor: string }) => u.factor === '50');
    let res = await owner
      .patch(`/api/v1/items/${itemId}/units/${thirty.id}`)
      .send({ isDefault: true });
    expect(bori(res.body.data.sizes)).toEqual(['30*', '50']);
    res = await owner.patch(`/api/v1/items/${itemId}/units/${thirty.id}`).send({ isActive: false });
    expect(bori(res.body.data.sizes)).toEqual(['50*']);
    // Adding a retired size back restores it.
    res = await owner
      .post(`/api/v1/items/${itemId}/units`)
      .send({ unitId: ids.bori, factor: '30' });
    expect(res.status).toBe(201);
    expect(bori(res.body.data.sizes)).toEqual(['30', '50*']);

    expect(
      (await owner.post(`/api/v1/items/${itemId}/units`).send({ unitId: ids.bori, factor: '50' }))
        .status,
    ).toBe(409);
    expect(
      (await owner.post(`/api/v1/items/${itemId}/units`).send({ unitId: ids.kg, factor: '2' }))
        .status,
    ).toBe(400);
    expect(
      (await staff.post(`/api/v1/items/${itemId}/units`).send({ unitId: ids.bori, factor: '40' }))
        .status,
    ).toBe(403);
    expect(
      (await staff.patch(`/api/v1/items/${itemId}/units/${fifty.id}`).send({ isActive: false }))
        .status,
    ).toBe(403);
  });
});
