import { readFileSync } from 'node:fs';
import { aiPlanSchema, type AiPlan, type VoicePlanAnswers } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, previewAndPost, type Agent } from './helpers.js';

/**
 * The 10-prompt voice QA suite, replayed deterministically.
 *
 * `voice-qa.recorded.json` holds what the live Gemini model actually returned for each prompt
 * during the QA run on 2026-11-27/28 (gemini-3.5-flash), so these tests exercise the real
 * extraction shapes without spending quota. Everything after extraction is real: resolution,
 * questions, preview, posting, database. Demo fixture: Ramesh Kirana is a CUSTOMER, Kisan
 * Mandi Traders a SUPPLIER, chana bori = 40 kg, G1/G2 hold opening chana stock.
 */
type Recorded = Record<string, { text: string; plan: AiPlan }>;
const RECORDED: Recorded = JSON.parse(
  readFileSync(new URL('./voice-qa.recorded.json', import.meta.url), 'utf8'),
) as Recorded;
const prompt = (n: number) => RECORDED[String(n)]!.text;

// Gemini's first answer for prompt 4 left the second sale's product out ("1 bori becho").
const T4_NO_ITEM = `${prompt(4)} [first live extraction]`;
const firstT4 = structuredClone(RECORDED['4']!.plan);
firstT4.operations[1]!.lines[0]!.item = null;

class Replay implements TransactionExtractor {
  async extract(text: string) {
    const hit = Object.values(RECORDED).find((r) => r.text === text)?.plan;
    const plan = hit ?? (text === T4_NO_ITEM ? firstT4 : undefined);
    if (!plan) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return aiPlanSchema.parse(plan);
  }
}

const db = createTestDb();
let owner: Agent;
let g: { G1: string; G2: string };

beforeEach(async () => {
  await resetAllData(db);
  const s = await seedDemo(db);
  g = s.ids.godowns;
  owner = await loginAs(buildApp(db, { extractor: new Replay() }), DEMO.owner.phone);
});
afterAll(async () => {
  await db.$disconnect();
});

type Data = {
  status: string;
  extraction: AiPlan;
  clarifications: {
    operationIndex: number;
    field: string;
    reason: string;
    lineIndex?: number;
    params?: Record<string, string>;
    options: { id: string; label: string }[];
  }[];
  warnings: { code: string; operationIndex?: number }[];
  plan?: {
    canPost: boolean;
    confirm: object | null;
    newParties: { name: string; type: string }[];
    operations: {
      type: string;
      totalAmount: string;
      paidAmount: string;
      creditAmount: string;
      lines: { godown: { code: string }; quantity: string; quantityBase: string; amount: string }[];
    }[];
    stockEffects: { godown: { code: string }; change: string }[];
    summary: Record<string, unknown>;
  };
  answer?: { report: Record<string, unknown> };
};
const counts = async () => ({
  transactions: await db.transaction.count(),
  parties: await db.party.count(),
});
async function interpret(text: string, previous?: Data, answers?: VoicePlanAnswers): Promise<Data> {
  const res = await owner
    .post('/api/v1/voice/interpret')
    .send(previous ? { text, extraction: previous.extraction, answers } : { text });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as Data;
}
const asks = (d: Data) => d.clarifications.map((c) => `${c.operationIndex}:${c.field}:${c.reason}`);
const NEW = { newParty: true as const };
const fromG1 = () => ({ lines: [{ godownId: g.G1 }] });

/** Confirms, checks the database grew as expected, and that a retry adds nothing. */
async function confirmTwice(d: Data, expected: { transactions: number; parties: number }) {
  const before = await counts();
  const key = newKey();
  const first = await owner
    .post('/api/v1/plans')
    .set('Idempotency-Key', key)
    .send(d.plan!.confirm!);
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  const after = await counts();
  expect({
    t: after.transactions - before.transactions,
    p: after.parties - before.parties,
  }).toEqual({
    t: expected.transactions,
    p: expected.parties,
  });
  const again = await owner
    .post('/api/v1/plans')
    .set('Idempotency-Key', key)
    .send(d.plan!.confirm!);
  expect(again.status).toBe(200);
  expect(await counts()).toEqual(after);
  return first.body.data as { profit: Record<string, string> };
}
const change = (d: Data) =>
  Object.fromEntries(d.plan!.stockEffects.map((s) => [s.godown.code, s.change]));

describe('QA 1: purchase, 2/3 split, two sales, profit', () => {
  it('extracts every operation and posts ₹355 / ₹275 / COGS ₹213 / profit ₹62', async () => {
    const before = await counts();
    const first = await interpret(prompt(1));
    expect(first.extraction.operations.map((o) => o.intent)).toEqual(['PURCHASE', 'SALE', 'SALE']);
    // "Ramesh" is only Ramesh Kirana, a customer: asked, not used for a purchase.
    expect(asks(first)).toEqual(['0:party:OTHER_ROLE']);
    const d = await interpret(prompt(1), first, { operations: [NEW] });
    expect(d.status).toBe('READY');
    expect(d.plan!.newParties.map((p) => `${p.name}:${p.type}`)).toEqual([
      'Ramesh:SUPPLIER',
      'Advik:CUSTOMER',
      'Akshat:CUSTOMER',
    ]);
    expect(
      d.plan!.operations[0]!.lines.map((l) => [l.godown.code, l.quantity, l.quantityBase]),
    ).toEqual([
      ['G1', '2.000', '40.000'],
      ['G2', '3.000', '60.000'],
    ]);
    expect(d.plan!.summary).toMatchObject({
      purchases: '355.00',
      sales: '275.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
    });
    expect(change(d)).toEqual({ G1: '0.000', G2: '40.000' }); // 2 bori / 40 kg left, in G2
    expect(await counts()).toEqual(before);
    const posted = await confirmTwice(d, { transactions: 3, parties: 3 });
    expect(posted.profit).toMatchObject({
      revenue: '275.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
    });
  });
});

describe('QA 2: 25 kg bags and part cash', () => {
  it('uses 25 kg for quantity and price; ₹800 cash + ₹500 udhaar; profit ₹300', async () => {
    const d = await interpret(prompt(2));
    expect(d.status).toBe('READY');
    const [buy, sale] = d.plan!.operations;
    expect(buy).toMatchObject({ totalAmount: '4000.00' });
    expect(buy!.lines.map((l) => l.quantityBase)).toEqual(['25.000', '75.000']); // 100 kg
    expect(sale).toMatchObject({
      totalAmount: '1300.00',
      paidAmount: '800.00',
      creditAmount: '500.00',
    });
    expect(sale!.lines[0]).toMatchObject({ quantityBase: '25.000' }); // 25 kg out of G2
    expect(d.plan!.summary).toMatchObject({
      costOfGoodsSold: '1000.00',
      grossProfit: '300.00',
      cashReceived: '800.00',
      udhaarGiven: '500.00',
    });
    const posted = await confirmTwice(d, { transactions: 2, parties: 2 });
    expect(posted.profit).toMatchObject({
      revenue: '1300.00',
      cashReceived: '800.00',
      udhaarGiven: '500.00',
      grossProfit: '300.00',
    });
  });
});

describe('QA 3: two purchases at different rates, then a sale', () => {
  it('costs the sale at the LATEST purchase (₹1,100/bori), not the average', async () => {
    const first = await interpret(prompt(3));
    expect(first.extraction.operations.map((o) => o.intent)).toEqual([
      'PURCHASE',
      'PURCHASE',
      'SALE',
    ]);
    expect(asks(first)).toEqual(['2:godown:MISSING']); // the sale's godown was not said
    const d = await interpret(prompt(3), first, { operations: [{}, {}, fromG1()] });
    expect(d.plan!.summary).toMatchObject({
      sales: '2800.00',
      costOfGoodsSold: '2200.00',
      grossProfit: '600.00',
    });
    await confirmTwice(d, { transactions: 3, parties: 3 });
  });
});

describe('QA 4: new supplier and new customer', () => {
  it('proposes both, creates them once on confirm; profit ₹250', async () => {
    const before = await counts();
    const first = await interpret(prompt(4));
    const d = await interpret(prompt(4), first, { operations: [{}, fromG1()] });
    expect(d.plan!.newParties.map((p) => `${p.name}:${p.type}`)).toEqual([
      'Narmada Foods:SUPPLIER',
      'Saraswati Kirana:CUSTOMER',
    ]);
    expect(d.plan!.summary).toMatchObject({ grossProfit: '250.00' });
    expect(await counts()).toEqual(before);
    await confirmTwice(d, { transactions: 2, parties: 2 });
    expect(
      await db.party.count({ where: { name: { in: ['Narmada Foods', 'Saraswati Kirana'] } } }),
    ).toBe(2);
  });

  it('a later step that names no product uses the one product of the command', async () => {
    const first = await interpret(T4_NO_ITEM);
    expect(asks(first)).toEqual(['1:godown:MISSING']); // product NOT asked
    expect(first.warnings).toContainEqual(
      expect.objectContaining({ code: 'ITEM_FROM_COMMAND', operationIndex: 1 }),
    );
    const d = await interpret(T4_NO_ITEM, first, { operations: [{}, fromG1()] });
    expect(d.plan!.summary).toMatchObject({ grossProfit: '250.00' });
  });
});

describe('QA 5: same name, other role', () => {
  it('does not use the customer for a purchase, refuses a taken name, adds a new supplier once', async () => {
    const before = await counts();
    const first = await interpret(prompt(5));
    expect(asks(first)).toEqual(['0:party:OTHER_ROLE']);
    expect(first.clarifications[0]!.options[0]).toEqual({
      id: '__new_party__',
      label: 'Ramesh Kirana (Supplier)',
    });
    const taken = await interpret(prompt(5), first, {
      operations: [{ ...NEW, newPartyName: 'Ramesh Kirana' }],
    });
    expect(asks(taken)).toEqual(['0:party:NAME_TAKEN']);
    const d = await interpret(prompt(5), first, {
      operations: [{ ...NEW, newPartyName: 'Ramesh Wholesale' }],
    });
    expect(d.plan!.newParties).toEqual([
      expect.objectContaining({ name: 'Ramesh Wholesale', type: 'SUPPLIER' }),
    ]);
    expect(await counts()).toEqual(before);
    await confirmTwice(d, { transactions: 1, parties: 1 });
    const customer = await db.party.findFirstOrThrow({ where: { name: 'Ramesh Kirana' } });
    expect(customer.type).toBe('CUSTOMER'); // the existing record is untouched
  });
});

describe('QA 6: cash and udhaar kept apart from revenue', () => {
  it('sale ₹1,900 = ₹1,000 cash + ₹900 udhaar; COGS ₹1,400; profit ₹500', async () => {
    const first = await interpret(prompt(6));
    const d = await interpret(prompt(6), first, { operations: [{}, fromG1()] });
    expect(d.plan!.operations[1]).toMatchObject({
      totalAmount: '1900.00',
      paidAmount: '1000.00',
      creditAmount: '900.00',
    });
    expect(d.plan!.summary).toMatchObject({
      purchases: '2100.00',
      sales: '1900.00',
      cashReceived: '1000.00',
      udhaarGiven: '900.00',
      costOfGoodsSold: '1400.00',
      grossProfit: '500.00',
    });
    await confirmTwice(d, { transactions: 2, parties: 2 });
  });
});

describe('QA 7: price unit not said', () => {
  it('asks per bori / kg / quintal, keeps the rest, then previews 3 × ₹80', async () => {
    const before = await counts();
    const first = await interpret(prompt(7));
    expect(asks(first)).toEqual(['0:rate:AMBIGUOUS']);
    expect(first.plan).toBeUndefined();
    const bori = first.clarifications[0]!.options.find((o) => o.label === 'bori')!.id;
    const d = await interpret(prompt(7), first, {
      operations: [{ lines: [{ rateUnitId: bori }] }],
    });
    expect(d.plan!.operations[0]).toMatchObject({ totalAmount: '240.00' });
    expect(await counts()).toEqual(before);
  });
});

describe('QA 8: godown split short of the quantity', () => {
  it('asks where the remaining bori go and never guesses the similar supplier', async () => {
    const before = await counts();
    const first = await interpret(prompt(8));
    expect(asks(first)).toEqual(['0:allocation:MISMATCH', '0:party:NOT_FOUND']);
    expect(first.clarifications[0]!.params).toMatchObject({
      allocated: '4',
      quantity: '5',
      remaining: '1',
    });
    // "Kisan Traders" is offered Kisan Mandi Traders, not given it.
    expect(first.clarifications[1]!.options.map((o) => o.label)).toEqual(
      expect.arrayContaining(['Kisan Traders', 'Kisan Mandi Traders']),
    );
    expect(first.plan).toBeUndefined();
    const d = await interpret(prompt(8), first, {
      operations: [{ ...NEW, lines: [{ remainderGodownId: g.G2 }] }],
    });
    expect(d.plan!.operations[0]!.lines.map((l) => [l.godown.code, l.quantity])).toEqual([
      ['G1', '2.000'],
      ['G2', '3.000'],
    ]);
    expect(await counts()).toEqual(before);
  });
});

describe('QA 9: profit question after confirming QA 1', () => {
  /**
   * The seed posts a walk-in Moong Dal sale dated "today 10:00" server time, which is or is not
   * "today" in India depending on the hour. Posted records cannot be edited (database guard),
   * so it is voided through the owner API to make "today" deterministic.
   */
  const voidSeedWalkInSale = async () => {
    const sale = await db.transaction.findFirstOrThrow({ where: { type: 'SALE', partyId: null } });
    const res = await owner
      .post(`/api/v1/transactions/${sale.id}/void`)
      .send({ reason: 'QA isolation' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  it('answers from posted records only; revenue, COGS, cash and udhaar apart', async () => {
    await voidSeedWalkInSale(); // today = the QA 1 entries only; voided sales never count
    const first = await interpret(prompt(1));
    const plan = await interpret(prompt(1), first, { operations: [NEW] });
    await confirmTwice(plan, { transactions: 3, parties: 3 });
    // An unconfirmed preview must not count.
    await interpret(prompt(2));
    const d = await interpret(prompt(9));
    expect(d.status).toBe('ANSWER');
    expect(d.answer!.report).toMatchObject({
      revenue: '275.00',
      purchases: '355.00',
      costOfGoodsSold: '213.00',
      grossProfit: '62.00',
      cashReceived: '0.00',
      udhaarGiven: '275.00',
      complete: true,
    });
  });

  it('reports missing cost for goods only opening stock supplied, instead of inventing it', async () => {
    // Moong Dal sold now. It was only ever opening stock: no purchase price exists.
    await voidSeedWalkInSale();
    const moong = await db.item.findFirstOrThrow({ where: { name: 'Moong Dal' } });
    const bori = await db.unit.findFirstOrThrow({ where: { code: 'bori' } });
    const { posted } = await previewAndPost(owner, '/sales', {
      lines: [{ itemId: moong.id, godownId: g.G2, quantity: '2', unitId: bori.id, rate: '3150' }],
      payment: { amount: '6300', mode: 'CASH' },
    });
    expect(posted.status).toBe(201);
    const first = await interpret(prompt(1));
    await confirmTwice(await interpret(prompt(1), first, { operations: [NEW] }), {
      transactions: 3,
      parties: 3,
    });
    const report = (await interpret(prompt(9))).answer!.report;
    expect(report).toMatchObject({
      revenue: '6575.00', // ₹6,300 Moong Dal + ₹275 chana
      cashReceived: '6300.00',
      complete: false,
      grossProfit: null,
      profitOnCostedSales: '62.00',
      missingCost: [expect.objectContaining({ name: 'Moong Dal' })],
    });
  });
});

describe('QA 10: purchase price missing', () => {
  it('asks the rate per bori once, keeps the rest, saves nothing until confirmed', async () => {
    const before = await counts();
    const first = await interpret(prompt(10));
    expect(asks(first)).toEqual(['0:rate:MISSING']);
    expect(first.clarifications[0]!.params).toEqual({ unit: 'bori' });
    const d = await interpret(prompt(10), first, { operations: [{ lines: [{ rate: '700' }] }] });
    expect(d.status).toBe('READY'); // no second "per which unit?" question
    expect(d.plan!.operations[0]).toMatchObject({ totalAmount: '2800.00' });
    expect(await counts()).toEqual(before);
    await confirmTwice(d, { transactions: 1, parties: 1 });
  });
});
