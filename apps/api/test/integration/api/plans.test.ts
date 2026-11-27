import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { createFixtureBusiness, type Fixture } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, type Agent } from './helpers.js';

/**
 * The exact command from the bug report, end to end through the API:
 * interpret (AI answer replayed) → plan preview → confirm → database → profit.
 * Runs in a fresh fixture business: chana's bori is normally 40 kg, both godowns are empty,
 * and Ramesh, Advik and Akshat do not exist yet.
 */
const COMMAND = `आज मैंने रमेश से 5 बोरी चने की खरीदी। हर बोरी का weight 20 kg है। बोरी का price ₹71 है।
Godown 2 में 3 बोरी रखी है।
Godown 1 में 2 बोरी रखी है।
Godown 2 से मैंने 1 बोरी Advik को दी है, वो दी है ₹85 के price में।
Godown 1 से मैंने दोनों बोरी बेच दी है Akshat को, ₹95 के price में।
तो मुझे कितना profit हुआ?`;

const line = (over: object) => ({
  item: 'chana',
  quantity: null,
  unit: 'bori',
  unitSize: null,
  rate: null,
  rateUnit: null,
  amount: null,
  godown: null,
  toGodown: null,
  allocations: null,
  ...over,
});
const op = (over: object) => ({
  intent: 'SALE',
  party: null,
  lines: [],
  totalAmount: null,
  payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
  ...over,
});

/** What the extraction must say for COMMAND (rates per bori, as the report specifies). */
const EXACT: AiPlan = aiPlanSchema.parse({
  operations: [
    op({
      intent: 'PURCHASE',
      party: 'रमेश',
      lines: [
        line({
          item: 'chane', // Hindi oblique form, as Gemini returned it
          quantity: '5',
          unitSize: { quantity: '20', unit: 'kg' },
          rate: '71',
          rateUnit: 'bori',
          allocations: [
            { quantity: '3', godown: 'Godown 2' },
            { quantity: '2', godown: 'Godown 1' },
          ],
        }),
      ],
    }),
    // No bag size and no price unit repeated: both come from the purchase above.
    op({ party: 'Advik', lines: [line({ quantity: '1', rate: '85', godown: 'Godown 2' })] }),
    op({ party: 'Akshat', lines: [line({ quantity: '2', rate: '95', godown: 'Godown 1' })] }),
  ],
  question: 'PROFIT',
  unclear: [],
});

const PROFIT_QUESTION = 'Ab batao kitna profit hua?';
const RECORDED: Record<string, AiPlan> = {
  [COMMAND]: EXACT,
  [PROFIT_QUESTION]: { operations: [], question: 'PROFIT', about: null, unclear: [] },
};

class RecordedExtractor implements TransactionExtractor {
  async extract(text: string) {
    const answer = RECORDED[text];
    if (!answer) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return answer;
  }
}

const db = createTestDb();
let f: Fixture;
let owner: Agent;
let staff: Agent;

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
  const app = buildApp(db, { extractor: new RecordedExtractor() });
  const phone = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).phone;
  owner = await loginAs(app, await phone(f.owner.userId));
  staff = await loginAs(app, await phone(f.staff.userId));
});

afterAll(async () => {
  await db.$disconnect();
});

const stock = async (godown: 'g1' | 'g2') =>
  (
    await db.stockBalance.findUnique({
      where: { godownId_itemId: { godownId: f.godowns[godown], itemId: f.items.chana } },
    })
  )?.quantity.toFixed(3) ?? '0.000';
const partyByName = (name: string) =>
  db.party.findFirst({ where: { businessId: f.businessId, name } });
const counts = async () => ({
  parties: await db.party.count({ where: { businessId: f.businessId } }),
  transactions: await db.transaction.count({ where: { businessId: f.businessId } }),
});

const interpret = (agent: Agent, text: string) =>
  agent.post('/api/v1/voice/interpret').send({ text });
const confirmPlan = (agent: Agent, confirm: object, key = newKey()) =>
  agent.post('/api/v1/plans').set('Idempotency-Key', key).send(confirm);

describe('the exact command from the report', () => {
  it('previews the purchase, both allocations, both sales and the profit', async () => {
    const before = await counts();
    const res = await interpret(owner, COMMAND);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = res.body.data;
    expect(d.status).toBe('READY');
    expect(d.operationCount).toBe(3);
    expect(d.question).toBe('PROFIT');
    const plan = d.plan;
    expect(plan.canPost).toBe(true);

    // New parties, with roles, proposed — not created.
    expect(plan.newParties).toEqual([
      { ref: 'p1', name: 'Ramesh', type: 'SUPPLIER', aliases: ['रमेश'] },
      { ref: 'p2', name: 'Advik', type: 'CUSTOMER', aliases: [] },
      { ref: 'p3', name: 'Akshat', type: 'CUSTOMER', aliases: [] },
    ]);
    expect(await counts()).toEqual(before);

    const [purchase, sale1, sale2] = plan.operations;
    // PURCHASE: 5 bori × 20 kg = 100 kg, ₹71 per bori = ₹355, split G2 3 bori / G1 2 bori.
    expect(purchase).toMatchObject({
      type: 'PURCHASE',
      party: { isNew: true, name: 'Ramesh' },
      totalAmount: '355.00',
    });
    expect(
      purchase.lines.map((l: Record<string, { code?: string } | string>) => [
        (l.godown as { code: string }).code,
        l.quantity,
        (l.unit as { code: string }).code,
        l.unitSize,
        l.quantityBase,
        l.rate,
        (l.rateUnit as { code: string }).code,
        l.amount,
      ]),
    ).toEqual([
      ['G2', '3.000', 'bori', '20.000', '60.000', '71.00', 'bori', '213.00'],
      ['G1', '2.000', 'bori', '20.000', '40.000', '71.00', 'bori', '142.00'],
    ]);
    // SALE 1: Advik, G2, 1 bori (20 kg) × ₹85.  SALE 2: Akshat, G1, 2 bori (40 kg) × ₹95.
    expect(sale1).toMatchObject({
      type: 'SALE',
      party: { isNew: true, name: 'Advik' },
      totalAmount: '85.00',
      lines: [
        { godown: { code: 'G2' }, quantity: '1.000', quantityBase: '20.000', amount: '85.00' },
      ],
    });
    expect(sale2).toMatchObject({
      type: 'SALE',
      party: { isNew: true, name: 'Akshat' },
      totalAmount: '190.00',
      lines: [
        { godown: { code: 'G1' }, quantity: '2.000', quantityBase: '40.000', amount: '190.00' },
      ],
    });

    // Remaining stock after the whole plan: G1 0 kg, G2 40 kg.
    const after = Object.fromEntries(
      plan.stockEffects.map((s: { godown: { code: string }; after: string }) => [
        s.godown.code,
        s.after,
      ]),
    );
    expect(after).toEqual({ G1: '0.000', G2: '40.000' });

    // SUMMARY
    expect(plan.summary).toMatchObject({
      basis: 'LATEST_PURCHASE_COST',
      purchases: '355.00',
      sales: '275.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
      complete: true,
      cashReceived: '0.00', // nothing was said to be paid: all udhaar
      udhaarGiven: '275.00',
      udhaarTaken: '355.00',
    });
    expect(plan.summary.remaining).toEqual([
      expect.objectContaining({
        purchasedBase: '100.000',
        soldBase: '60.000',
        remainingBase: '40.000',
        remainingInUnit: '2.000',
        unit: expect.objectContaining({ code: 'bori' }),
      }),
    ]);
    expect(plan.summary.soldLines.map((l: { costOfGoods: string }) => l.costOfGoods)).toEqual([
      '71.00',
      '142.00',
    ]);
  });

  it('posts everything atomically on confirm, once, and reports the same profit', async () => {
    const plan = (await interpret(owner, COMMAND)).body.data.plan;
    const key = newKey();
    const res = await confirmPlan(owner, plan.confirm, key);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.transactions.map((t: { type: string }) => t.type)).toEqual([
      'PURCHASE',
      'SALE',
      'SALE',
    ]);

    // Parties created once, with the right roles, and linked.
    const ramesh = await partyByName('Ramesh');
    const advik = await partyByName('Advik');
    const akshat = await partyByName('Akshat');
    expect([ramesh?.type, advik?.type, akshat?.type]).toEqual(['SUPPLIER', 'CUSTOMER', 'CUSTOMER']);
    expect(ramesh?.aliases).toEqual(['ramesh', 'रमेश']);
    expect(res.body.data.transactions[0].party.id).toBe(ramesh!.id);

    // Stock movements per godown; balances; udhaar.
    expect(await stock('g1')).toBe('0.000');
    expect(await stock('g2')).toBe('40.000');
    const movements = await db.stockMovement.findMany({
      where: { businessId: f.businessId },
      orderBy: { createdAt: 'asc' },
      select: { type: true, quantityBase: true, godownId: true },
    });
    expect(
      movements
        .map((m) => [m.type, m.godownId === f.godowns.g1 ? 'G1' : 'G2', m.quantityBase.toFixed(3)])
        .sort(),
    ).toEqual(
      [
        ['PURCHASE_IN', 'G1', '40.000'],
        ['PURCHASE_IN', 'G2', '60.000'],
        ['SALE_OUT', 'G1', '-40.000'],
        ['SALE_OUT', 'G2', '-20.000'],
      ].sort(),
    );
    expect(ramesh!.balance.toFixed(2)).toBe('-355.00'); // we owe Ramesh
    expect(advik!.balance.toFixed(2)).toBe('85.00');
    expect(akshat!.balance.toFixed(2)).toBe('190.00');

    // Profit from the POSTED data (not the preview): same ₹62.
    expect(res.body.data.profit).toMatchObject({
      revenue: '275.00',
      purchases: '355.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
      complete: true,
    });

    // Idempotent: the same key returns the same three transactions and changes nothing.
    const again = await confirmPlan(owner, plan.confirm, key);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.transactions.map((t: { id: string }) => t.id)).toEqual(
      res.body.data.transactions.map((t: { id: string }) => t.id),
    );
    expect(await counts()).toEqual({ parties: 3 + 3, transactions: 3 });
    expect(await stock('g2')).toBe('40.000');

    // "Ab batao kitna profit hua?" alone: today's profit from posted sales.
    const answer = (await interpret(owner, PROFIT_QUESTION)).body.data;
    expect(answer.status).toBe('ANSWER');
    expect(answer.answer.report).toMatchObject({
      revenue: '275.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
      cashReceived: '0.00',
    });
  });

  it('cannot be confirmed without the matching preview, and staff can confirm it', async () => {
    const plan = (await interpret(staff, COMMAND)).body.data.plan;
    const tampered = {
      ...plan.confirm,
      plan: {
        ...plan.confirm.plan,
        operations: [plan.confirm.plan.operations[0], plan.confirm.plan.operations[1]],
      },
    };
    expect((await confirmPlan(staff, tampered)).status).toBe(428); // CONFIRMATION_REQUIRED
    expect((await confirmPlan(owner, plan.confirm)).status).toBe(428); // another user's preview
    expect((await confirmPlan(staff, plan.confirm)).status).toBe(201);
  });
});

describe('plan safety', () => {
  const base = () => ({
    newParties: [{ ref: 'p1', name: 'Advik', type: 'CUSTOMER', aliases: [] }],
    operations: [
      {
        type: 'PURCHASE',
        partyId: f.parties.supplier,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: '2',
            unitId: f.units.bori,
            rate: '71',
            unitSize: '20',
          },
        ],
      },
      {
        type: 'SALE',
        partyId: 'new:p1',
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: '2',
            unitId: f.units.bori,
            rate: '95',
            unitSize: '20',
          },
        ],
      },
    ],
  });

  it('flags a sale from a godown without enough stock at that step', async () => {
    const plan = base();
    plan.operations[1]!.lines[0]!.godownId = f.godowns.g2; // G2 is empty
    const res = await owner.post('/api/v1/plans/preview').send(plan);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.canPost).toBe(false);
    expect(res.body.data.confirm).toBeNull();
    expect(res.body.data.operations[1].warnings[0]).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      available: '0.000',
      required: '40.000',
    });
  });

  it('rolls back everything (parties too) when one operation fails at posting', async () => {
    // Preview a purchase into G1 followed by a sale from G2, where 40 kg exist at preview time…
    await db.stockBalance.upsert({
      where: { godownId_itemId: { godownId: f.godowns.g2, itemId: f.items.chana } },
      create: {
        businessId: f.businessId,
        godownId: f.godowns.g2,
        itemId: f.items.chana,
        quantity: '40',
      },
      update: { quantity: '40' },
    });
    const plan = base();
    plan.operations[1]!.lines[0]!.godownId = f.godowns.g2;
    const preview = (await owner.post('/api/v1/plans/preview').send(plan)).body.data;
    expect(preview.canPost).toBe(true);
    // …then that stock disappears before the user confirms.
    await db.stockBalance.update({
      where: { godownId_itemId: { godownId: f.godowns.g2, itemId: f.items.chana } },
      data: { quantity: '10' },
    });
    const before = await counts();
    const res = await confirmPlan(owner, preview.confirm);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await counts()).toEqual(before); // no purchase, no sale, no new party
    expect(await partyByName('Advik')).toBeNull();
    expect(await stock('g1')).toBe('0.000');
  });

  it('refuses a new party whose name already exists, and a duplicate within the plan', async () => {
    const dup = base();
    dup.newParties[0]!.name = 'Om Dal Mill';
    const res = await owner.post('/api/v1/plans/preview').send(dup);
    expect(res.status).toBe(409);
    const twice = base();
    twice.newParties.push({ ref: 'p2', name: 'advik', type: 'CUSTOMER', aliases: [] });
    expect((await owner.post('/api/v1/plans/preview').send(twice)).status).toBe(400);
  });

  it('keeps owner-only overrides owner-only', async () => {
    const plan = base();
    (plan.operations[1] as Record<string, unknown>).negativeStockOverride = { reason: 'counted' };
    expect((await staff.post('/api/v1/plans/preview').send(plan)).status).toBe(403);
  });

  it('prices a per-kg rate on resized bags by weight', async () => {
    const plan = base();
    plan.operations[0]!.lines[0]!.rate = '3.55';
    (plan.operations[0]!.lines[0] as Record<string, unknown>).rateUnitId = f.units.kg;
    const res = (await owner.post('/api/v1/plans/preview').send(plan)).body.data;
    // 2 bori × 20 kg = 40 kg × ₹3.55 = ₹142
    expect(res.operations[0].lines[0]).toMatchObject({
      quantity: '2.000',
      quantityBase: '40.000',
      rateUnit: { code: 'kg' },
      amount: '142.00',
    });
  });
});
