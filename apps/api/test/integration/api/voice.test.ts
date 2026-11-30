import { aiExtractionSchema, type AiExtraction } from '@boltabiz/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import type { ExtractionHints } from '../../../src/modules/voice/prompt.js';
import { createParty } from '../../../src/modules/catalog/catalog.service.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createFixtureBusiness } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, type Agent } from './helpers.js';

// The exact JSON gemini-3.5-flash returned for these commands during development,
// replayed so the tests are deterministic and use no API quota.
const EX1 =
  'Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.';
const EX2 = 'Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.';
const EX3 = 'Godown 1 se 20 bori chana Godown 2 mein transfer karo.';
const COUNT = 'Godown 1 mein chana 68 bori aur cheeni 34 bori gin liya';
// Dictated in Hindi: Wispr Flow writes Devanagari, the party is stored in English.
const HINDI_SALE = 'रमेश किराना को गोदाम 1 से 5 बोरी चना 2500 रुपये बोरी के भाव से उधार दिया';
const HINDI_UNKNOWN = 'अग्रवाल ब्रदर्स को गोदाम 1 से 5 बोरी चना 2500 रुपये बोरी के भाव से उधार दिया';
const hindiSale = (party: string) => ({
  intent: 'SALE',
  party,
  lines: [
    {
      item: 'चना',
      quantity: '5',
      unit: 'बोरी',
      unitSize: null,
      rate: '2500',
      rateUnit: 'बोरी',
      amount: null,
      godown: 'गोदाम 1',
      toGodown: null,
    },
  ],
  totalAmount: null,
  payment: { status: 'NONE', amount: null, mode: null },
  unclear: [],
});
const RECORDED: Record<string, unknown> = {
  [HINDI_SALE]: hindiSale('रमेश किराना'),
  [HINDI_UNKNOWN]: hindiSale('अग्रवाल ब्रदर्स'),
  [EX1]: {
    intent: 'PURCHASE',
    party: 'Sharma ji',
    lines: [
      {
        item: 'chana',
        quantity: '50',
        unit: 'bori',
        unitSize: { quantity: '50', unit: 'kilo' },
        rate: '4200',
        rateUnit: 'quintal',
        amount: null,
        godown: 'Godown 2',
        toGodown: null,
      },
    ],
    totalAmount: null,
    payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
    unclear: [],
  },
  [EX2]: {
    intent: 'SALE',
    party: 'Gupta Traders',
    lines: [
      {
        item: 'chana',
        quantity: '10',
        unit: 'bori',
        unitSize: null,
        rate: null,
        rateUnit: null,
        amount: null,
        godown: null,
        toGodown: null,
      },
    ],
    totalAmount: '25000',
    payment: { status: 'PARTIAL', amount: '2000', mode: 'CASH' },
    unclear: [],
  },
  [EX3]: {
    intent: 'STOCK_TRANSFER',
    party: null,
    lines: [
      {
        item: 'chana',
        quantity: '20',
        unit: 'bori',
        unitSize: null,
        rate: null,
        rateUnit: null,
        amount: null,
        godown: 'Godown 1',
        toGodown: 'Godown 2',
      },
    ],
    totalAmount: null,
    payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
    unclear: [],
  },
  [COUNT]: {
    intent: 'STOCK_COUNT',
    party: null,
    lines: [
      {
        item: 'chana',
        quantity: '68',
        unit: 'bori',
        unitSize: null,
        rate: null,
        rateUnit: null,
        amount: null,
        godown: 'Godown 1',
        toGodown: null,
      },
      {
        item: 'cheeni',
        quantity: '34',
        unit: 'bori',
        unitSize: null,
        rate: null,
        rateUnit: null,
        amount: null,
        godown: 'Godown 1',
        toGodown: null,
      },
    ],
    totalAmount: null,
    payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
    unclear: [],
  },
};

class RecordedExtractor implements TransactionExtractor {
  calls: { text: string; hints: ExtractionHints }[] = [];
  async extract(text: string, hints: ExtractionHints): Promise<AiExtraction> {
    this.calls.push({ text, hints });
    const answer = RECORDED[text];
    if (!answer) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return aiExtractionSchema.parse(answer);
  }
}

const db = createTestDb();
let extractor: RecordedExtractor;
let app: ReturnType<typeof buildApp>;
let s: DemoSeedResult;
let owner: Agent;

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  extractor = new RecordedExtractor();
  app = buildApp(db, { extractor });
  owner = await loginAs(app, DEMO.owner.phone);
});

afterAll(async () => {
  await db.$disconnect();
});

const interpret = (body: object) => owner.post('/api/v1/voice/interpret').send(body);
const confirm = (confirmBody: object, key = newKey()) =>
  owner.post('/api/v1/transactions').set('Idempotency-Key', key).send(confirmBody);
const stock = async (item: keyof DemoSeedResult['ids']['items'], godown: 'G1' | 'G2') => {
  const row = await db.stockBalance.findUniqueOrThrow({
    where: { godownId_itemId: { godownId: s.ids.godowns[godown], itemId: s.ids.items[item] } },
  });
  return row.quantity.toFixed(3);
};
const balance = async (party: keyof DemoSeedResult['ids']['parties']) =>
  (await db.party.findUniqueOrThrow({ where: { id: s.ids.parties[party] } })).balance.toFixed(2);

describe('example 1: purchase with a stated bag size and a per-quintal rate', () => {
  it('previews correctly and changes records only after confirmation', async () => {
    const res = await interpret({ text: EX1 });
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d).toMatchObject({ status: 'READY', intent: 'PURCHASE', transactionType: 'PURCHASE' });
    expect(d.warnings.map((w: { code: string }) => w.code)).toEqual([
      'UNIT_SIZE_APPLIED',
      'PAYMENT_NOT_MENTIONED',
    ]);
    const t = d.preview.transaction;
    expect(t.party).toMatchObject({
      name: 'Sharma Anaj Bhandar',
      balanceBefore: '0.00',
      balanceAfter: '-105000.00',
    });
    // 50 bori × 50 kg = 2,500 kg; 25 quintal × ₹4,200 = ₹1,05,000
    expect(t.lines[0]).toMatchObject({
      item: { name: 'Chana' },
      godown: { code: 'G2' },
      quantityBase: '2500.000',
      rate: '4200.00',
      rateUnit: { code: 'quintal' },
      amount: '105000.00',
    });
    expect(t).toMatchObject({
      totalAmount: '105000.00',
      paidAmount: '0.00',
      creditAmount: '105000.00',
    });
    expect(d.preview.stockEffects).toEqual([
      expect.objectContaining({ before: '600.000', change: '2500.000', after: '3100.000' }),
    ]);

    // Nothing written yet.
    expect(await stock('chana', 'G2')).toBe('600.000');
    expect(await balance('sharmaAnaj')).toBe('0.00');

    const posted = await confirm(d.preview.confirm);
    expect(posted.status).toBe(201);
    expect(await stock('chana', 'G2')).toBe('3100.000');
    expect(await balance('sharmaAnaj')).toBe('-105000.00');
  });
});

describe('example 2: sale with a total and partial cash', () => {
  it('asks which godown, then previews and posts once', async () => {
    const first = await interpret({ text: EX2 });
    expect(first.body.data.status).toBe('NEEDS_CLARIFICATION');
    expect(first.body.data.clarifications).toEqual([
      expect.objectContaining({
        field: 'godown',
        reason: 'MISSING',
        lineIndex: 0,
        options: [
          expect.objectContaining({ id: s.ids.godowns.G1 }),
          expect.objectContaining({ id: s.ids.godowns.G2 }),
        ],
      }),
    ]);

    // Answer without calling the AI again.
    const second = await interpret({
      text: EX2,
      extraction: first.body.data.extraction,
      answers: { lines: [{ godownId: s.ids.godowns.G1 }] },
    });
    expect(extractor.calls).toHaveLength(1);
    const d = second.body.data;
    expect(d.status).toBe('READY');
    expect(d.warnings.map((w: { code: string }) => w.code)).toEqual(['RATE_FROM_TOTAL']);
    expect(d.preview.transaction).toMatchObject({
      type: 'SALE',
      party: { name: 'Gupta Traders', balanceBefore: '0.00', balanceAfter: '23000.00' },
      totalAmount: '25000.00',
      paidAmount: '2000.00',
      creditAmount: '23000.00',
      paymentMode: 'CASH',
    });
    expect(d.preview.transaction.lines[0]).toMatchObject({
      quantity: '10.000',
      unit: { code: 'bori' },
      rate: '2500.00',
      amount: '25000.00',
    });
    expect(await stock('chana', 'G1')).toBe('2800.000');

    const key = newKey();
    expect((await confirm(d.preview.confirm, key)).status).toBe(201);
    expect((await confirm(d.preview.confirm, key)).status).toBe(200); // retried: no duplicate
    expect(await stock('chana', 'G1')).toBe('2400.000');
    expect(await balance('guptaTraders')).toBe('23000.00');
    expect(await db.transaction.count({ where: { partyId: s.ids.parties.guptaTraders } })).toBe(1);
  });
});

describe('example 3: stock transfer', () => {
  it('moves stock between godowns after confirmation', async () => {
    const d = (await interpret({ text: EX3 })).body.data;
    expect(d).toMatchObject({ status: 'READY', transactionType: 'STOCK_TRANSFER' });
    expect(
      d.preview.stockEffects.map(
        (e: { godown: { code: string }; before: string; after: string }) => [
          e.godown.code,
          e.before,
          e.after,
        ],
      ),
    ).toEqual(
      expect.arrayContaining([
        ['G1', '2800.000', '2000.000'],
        ['G2', '600.000', '1400.000'],
      ]),
    );
    expect(await stock('chana', 'G1')).toBe('2800.000');
    expect((await confirm(d.preview.confirm)).status).toBe(201);
    expect(await stock('chana', 'G1')).toBe('2000.000');
    expect(await stock('chana', 'G2')).toBe('1400.000');
  });
});

describe('physical stock count', () => {
  it('compares counted with recorded stock without writing', async () => {
    const before = await db.stockMovement.count();
    const d = (await interpret({ text: COUNT })).body.data;
    expect(d.status).toBe('STOCK_COUNT');
    expect(
      d.stockCount.map(
        (l: {
          item: { name: string };
          recordedInUnit: string;
          varianceInUnit: string;
          status: string;
        }) => [l.item.name, l.recordedInUnit, l.varianceInUnit, l.status],
      ),
    ).toEqual([
      ['Chana', '70.000', '-2.000', 'SHORT'],
      ['Cheeni', '35.000', '-1.000', 'SHORT'],
    ]);
    expect(await db.stockMovement.count()).toBe(before);
  });
});

describe('safety', () => {
  it('sends product, unit and godown hints but no party names to the AI', async () => {
    await interpret({ text: EX3 });
    const hints = JSON.stringify(extractor.calls[0]!.hints);
    expect(hints).toContain('Chana');
    expect(hints).not.toMatch(/Sharma|Gupta|Bansal/);
  });

  it('rejects a tampered extraction and forged answer ids', async () => {
    const bad = await interpret({ text: EX3, extraction: { intent: 'SALE', lines: 'drop table' } });
    expect(bad.status).toBe(400);
    const first = (await interpret({ text: EX2 })).body.data;
    const forged = await interpret({
      text: EX2,
      extraction: first.extraction,
      answers: { lines: [{ godownId: 'someone-elses-godown' }] },
    });
    expect(forged.body.data.status).toBe('NEEDS_CLARIFICATION');
  });

  it('reports AI errors and missing configuration clearly', async () => {
    expect((await interpret({ text: 'kuch aur bolo' })).status).toBe(502);
    const noAi = await loginAs(buildApp(db, { extractor: null }), DEMO.owner.phone);
    const res = await noAi.post('/api/v1/voice/interpret').send({ text: EX1 });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_UNAVAILABLE');
    expect(res.body.error.details).toEqual({ reason: 'AI_NOT_CONFIGURED' });
  });

  it('requires login and limits AI calls per user', async () => {
    expect((await request(app).post('/api/v1/voice/interpret').send({ text: EX1 })).status).toBe(
      401,
    );
    const limited = buildApp(db, { extractor, voicePerMinute: 1 });
    const agent = await loginAs(limited, DEMO.staff.phone);
    expect((await agent.post('/api/v1/voice/interpret').send({ text: EX3 })).status).toBe(200);
    expect((await agent.post('/api/v1/voice/interpret').send({ text: EX3 })).status).toBe(429);
  });
});

describe('Hindi party names', () => {
  it('matches a Devanagari name to the English party of this business only', async () => {
    // Another business has a party with the same name; it must never be offered or used.
    const other = await createFixtureBusiness(db, 'Other Traders');
    const otherRamesh = await createParty(db, other.businessId, {
      name: 'Ramesh Kirana',
      type: 'CUSTOMER',
    });
    const partiesBefore = await db.party.count();
    const txnsBefore = await db.transaction.count();
    const before = await balance('ramesh');

    const res = await interpret({ text: HINDI_SALE });
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.status).toBe('READY'); // no party dialog
    expect(d.preview.input.partyId).toBe(s.ids.parties.ramesh);
    expect(d.preview.input.partyId).not.toBe(otherRamesh.id);
    expect(d.preview.transaction.party).toMatchObject({ name: 'Ramesh Kirana' });

    // Nothing is saved until the user confirms the preview.
    expect(await db.transaction.count()).toBe(txnsBefore);
    expect(await balance('ramesh')).toBe(before);
    expect((await confirm(d.preview.confirm)).status).toBe(201);
    expect(Number(await balance('ramesh'))).toBe(Number(before) + 12500);
    expect(await db.party.count()).toBe(partiesBefore); // no party created
  });

  it('proposes an unknown Hindi name as a new party, created only on confirm', async () => {
    const partiesBefore = await db.party.count();
    const d = (await interpret({ text: HINDI_UNKNOWN })).body.data;
    // Not matched to anyone else; shown as a new customer in the plan preview.
    expect(d.status).toBe('READY');
    expect(d.preview).toBeUndefined();
    expect(d.plan.newParties).toEqual([
      { ref: 'p1', name: 'Agraval Brothers', type: 'CUSTOMER', aliases: ['अग्रवाल ब्रदर्स'] },
    ]);
    expect(d.plan.operations[0].party).toMatchObject({ isNew: true, name: 'Agraval Brothers' });
    expect(await db.party.count()).toBe(partiesBefore); // nothing created by a preview
  });
});
