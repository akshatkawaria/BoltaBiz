import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, type Agent } from './helpers.js';

/** A bori is never shown as a fraction: "2.5 bori" is 2 bori + 15 kg; stock stays exact in kg. */
const READ: Record<string, AiPlan> = {
  'G2 mein kitna chana hai': aiPlanSchema.parse({
    operations: [],
    question: 'STOCK',
    about: { party: null, item: 'chana', godown: 'G2' },
    unclear: [],
  }),
  'G2 mein chana 17 bori nikla': aiPlanSchema.parse({
    operations: [
      {
        intent: 'STOCK_COUNT',
        party: null,
        lines: [
          {
            item: 'chana',
            quantity: '17',
            unit: 'bori',
            unitSize: null,
            rate: null,
            rateUnit: null,
            amount: null,
            godown: 'G2',
            toGodown: null,
            allocations: null,
          },
        ],
        totalAmount: null,
        payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
      },
    ],
    question: 'NONE',
    unclear: [],
  }),
};
class Recorded implements TransactionExtractor {
  async extract(text: string) {
    const plan = READ[text];
    if (!plan) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return plan;
  }
}

const db = createTestDb();
let s: DemoSeedResult;
let owner: Agent;
beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  owner = await loginAs(buildApp(db, { extractor: new Recorded() }), DEMO.owner.phone);
  // 690 kg of chana (40 kg bori) in G2 = 17.25 bori.
  await db.stockBalance.updateMany({
    where: { itemId: s.ids.items.chana, godownId: s.ids.godowns.G2 },
    data: { quantity: '690' },
  });
});
afterAll(async () => {
  await db.$disconnect();
});

const kg = (p: { whole: string; rest: string; restUnit?: string }) => p;

describe('bags shown whole, everywhere', () => {
  it('a 2.5 bori sale: preview, posted line and History say 2 bori + 15 kg; stock exact', async () => {
    const { preview, posted } = await previewAndPost(owner, '/transactions', {
      type: 'SALE',
      partyId: s.ids.parties.gupta,
      lines: [
        {
          itemId: s.ids.items.toor,
          godownId: s.ids.godowns.G1,
          quantity: '2.5',
          unitId: s.ids.units.bori,
          rate: '3500',
        },
      ],
    });
    expect(preview.body.data.transaction.lines[0]).toMatchObject({
      quantity: '2.500',
      quantityBase: '75.000',
      packages: kg({ whole: '2', rest: '15', restUnit: 'kg' }),
    });
    expect(posted.status).toBe(201);
    const list = await owner.get('/api/v1/transactions?limit=1');
    expect(list.body.data[0].items[0]).toMatchObject({
      quantity: '2.500',
      unit: 'bori',
      packages: { whole: '2', rest: '15', restUnit: 'kg' },
    });
    const detail = await owner.get(`/api/v1/transactions/${list.body.data[0].id}`);
    expect(detail.body.data.lines[0].packages).toEqual({ whole: '2', rest: '15', restUnit: 'kg' });
    // Nothing rounded away: 75 kg left the godown.
    const g1 = await db.stockBalance.findFirstOrThrow({
      where: { itemId: s.ids.items.toor, godownId: s.ids.godowns.G1 },
    });
    expect(g1.quantity.toString()).toBe('2925');
  });

  it('the voice stock answer says 17 bori + 10 kg', async () => {
    const res = await owner
      .post('/api/v1/voice/interpret')
      .send({ text: 'G2 mein kitna chana hai' });
    expect(res.body.data.answer.rows[0]).toMatchObject({
      quantityBase: '690.000',
      inUnit: '17.250',
      packages: { whole: '17', rest: '10', restUnit: 'kg' },
    });
  });

  it('a spoken count compares in whole bags + kg', async () => {
    const res = await owner
      .post('/api/v1/voice/interpret')
      .send({ text: 'G2 mein chana 17 bori nikla' });
    expect(res.body.data.stockCount[0]).toMatchObject({
      countedBase: '680.000',
      recordedBase: '690.000',
      varianceBase: '-10.000',
      packages: {
        counted: { whole: '17', rest: '0', restUnit: 'kg' },
        recorded: { whole: '17', rest: '10', restUnit: 'kg' },
        variance: { whole: '0', rest: '-10', restUnit: 'kg' },
      },
    });
  });
});
