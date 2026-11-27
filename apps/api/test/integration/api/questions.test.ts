import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, type Agent } from './helpers.js';

/** Spoken questions are answered from the books: the AI only says what was asked about. */
const question = (
  q: AiPlan['question'],
  about: Partial<NonNullable<AiPlan['about']>> | null = null,
): AiPlan =>
  aiPlanSchema.parse({
    operations: [],
    question: q,
    about: about && { party: null, item: null, godown: null, ...about },
    unclear: [],
  });
const ASKED: Record<string, AiPlan> = {
  'sharma kirana balance': question('BALANCE', {
    party: 'Sharma Kirana Store',
    item: null,
    godown: null,
  }),
  'hindi sharma balance': question('BALANCE', { party: 'शर्मा जी', item: null, godown: null }),
  everyone: question('BALANCE'),
  'unknown party': question('BALANCE', { party: 'Agarwal Brothers', item: null, godown: null }),
  'chana in g1': question('STOCK', { party: null, item: 'चने', godown: 'G1' }),
  'all stock': question('STOCK'),
  'unknown item': question('STOCK', { party: null, item: 'rajma', godown: null }),
  'profit yesterday': question('PROFIT', { daysAgo: '1' }),
  'profit this week': question('PROFIT', { period: 'WEEK' }),
  'profit this month': question('PROFIT', { period: 'MONTH' }),
  'eleven steps': aiPlanSchema.parse({
    operations: Array.from({ length: 11 }, (_, i) => ({
      intent: 'PAYMENT_IN',
      party: 'Gupta Traders',
      lines: [],
      totalAmount: null,
      payment: { status: 'FULL', amount: String(100 * (i + 1)), mode: 'CASH' },
    })),
    question: 'NONE',
    unclear: [],
  }),
};

class Asked implements TransactionExtractor {
  async extract(text: string) {
    const plan = ASKED[text];
    if (!plan) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return plan;
  }
}

const db = createTestDb();
let owner: Agent;
beforeEach(async () => {
  await resetAllData(db);
  await seedDemo(db);
  owner = await loginAs(buildApp(db, { extractor: new Asked() }), DEMO.owner.phone);
});
afterAll(async () => {
  await db.$disconnect();
});

const ask = async (text: string) => {
  const res = await owner.post('/api/v1/voice/interpret').send({ text });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.data.status).toBe('ANSWER');
  return res.body.data.answer;
};

describe('balance questions', () => {
  it("answers one party's udhaar", async () => {
    expect(await ask('sharma kirana balance')).toMatchObject({
      kind: 'BALANCE',
      match: 'unique',
      rows: [{ name: 'Sharma Kirana Store', balance: '38050.00', direction: 'RECEIVABLE' }],
    });
  });
  it('lists every party a Hindi name could mean', async () => {
    const a = await ask('hindi sharma balance');
    expect(a.match).toBe('ambiguous');
    expect(a.rows.map((r: { name: string }) => r.name).sort()).toEqual([
      'Sharma Anaj Bhandar',
      'Sharma Kirana Store',
    ]);
  });
  it('totals what everyone owes and is owed', async () => {
    expect(await ask('everyone')).toMatchObject({
      kind: 'BALANCE',
      totalReceivable: '49600.00',
      totalPayable: '117000.00',
    });
  });
  it('says so when nobody has that name', async () => {
    expect(await ask('unknown party')).toMatchObject({ match: 'none', rows: [] });
  });
});

describe('stock questions', () => {
  it('answers a product in a godown, in bags and kg (Hindi inflected name)', async () => {
    expect(await ask('chana in g1')).toMatchObject({
      kind: 'STOCK',
      notFound: { item: false, godown: false },
      rows: [
        {
          godown: { code: 'G1' },
          item: { name: 'Chana' },
          quantityBase: '2800.000',
          inUnit: '70.000',
          unit: 'bori',
        },
      ],
    });
  });
  it('lists all stock, and flags a product it does not know', async () => {
    expect((await ask('all stock')).rows.length).toBe(12);
    expect(await ask('unknown item')).toMatchObject({ notFound: { item: true } });
  });
});

describe('profit for other periods', () => {
  const ist = (msAgo: number) =>
    new Date(Date.now() - msAgo + 330 * 60_000).toISOString().slice(0, 10);
  it('answers yesterday, the last 7 days and this month (India time), not today', async () => {
    const yesterday = await ask('profit yesterday');
    expect(yesterday.kind).toBe('PROFIT_TODAY');
    expect(yesterday.report.period).toEqual({ day: ist(24 * 3600_000) });
    const week = await ask('profit this week');
    expect(week.report.period).toEqual({ kind: 'WEEK', from: ist(6 * 24 * 3600_000), to: ist(0) });
    const month = await ask('profit this month');
    expect(month.report.period).toEqual({
      kind: 'MONTH',
      from: `${ist(0).slice(0, 8)}01`,
      to: ist(0),
    });
  });
});

describe('commands with too many steps', () => {
  it('asks to split instead of failing or dropping steps', async () => {
    const res = await owner.post('/api/v1/voice/interpret').send({ text: 'eleven steps' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'UNSUPPORTED',
      tooManySteps: { steps: 11, max: 10 },
    });
  });
});
