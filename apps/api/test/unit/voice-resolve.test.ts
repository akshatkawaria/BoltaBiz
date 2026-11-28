import { ApiError } from '@google/genai';
import { aiExtractionSchema, type AiExtraction, type AiLine } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import { matchByName, matchGodown, normalizeForMatch } from '../../src/domain/matching.js';
import {
  RESPONSE_JSON_SCHEMA,
  simplifyJsonSchema,
  toAppError,
} from '../../src/modules/voice/extractor.js';
import { resolveExtraction, type CatalogSnapshot } from '../../src/modules/voice/resolve.js';

const snapshot: CatalogSnapshot = {
  units: [
    { id: 'kg', code: 'kg', name: 'Kilogram', nameHi: 'किलो', aliases: ['kilo', 'kilogram'] },
    { id: 'qtl', code: 'quintal', name: 'Quintal', nameHi: 'क्विंटल', aliases: ['kuntal'] },
    { id: 'bori', code: 'bori', name: 'Bori', nameHi: 'बोरी', aliases: ['bora', 'bag'] },
    { id: 'katta', code: 'katta', name: 'Katta', nameHi: 'कट्टा', aliases: [] },
  ],
  items: [
    {
      id: 'chana',
      name: 'Chana',
      nameHi: 'चना',
      aliases: ['chana'],
      isActive: true,
      baseUnitId: 'kg',
      units: [
        { unitId: 'kg', factor: '1' },
        { unitId: 'bori', factor: '40' },
        { unitId: 'qtl', factor: '100' },
      ],
    },
    {
      id: 'toor',
      name: 'Toor Dal',
      nameHi: 'तूर दाल',
      aliases: ['arhar', 'arhar dal'],
      isActive: true,
      baseUnitId: 'kg',
      units: [
        { unitId: 'kg', factor: '1' },
        { unitId: 'bori', factor: '30' },
      ],
    },
  ],
  godowns: [
    { id: 'g1', code: 'G1', name: 'Mandi Road Godown', nameHi: null, isActive: true },
    { id: 'g2', code: 'G2', name: 'Station Road Godown', nameHi: null, isActive: true },
  ],
  parties: [
    {
      id: 'sharmaKirana',
      name: 'Sharma Kirana Store',
      type: 'CUSTOMER',
      aliases: ['sharma ji', 'sharma'],
    },
    {
      id: 'sharmaAnaj',
      name: 'Sharma Anaj Bhandar',
      type: 'SUPPLIER',
      aliases: ['sharma ji', 'sharma'],
    },
    {
      id: 'guptaGeneral',
      name: 'Gupta General Store',
      type: 'CUSTOMER',
      aliases: ['gupta ji', 'gupta'],
    },
    { id: 'guptaTraders', name: 'Gupta Traders', type: 'CUSTOMER', aliases: [] },
    { id: 'verma', name: 'Verma Store', type: 'CUSTOMER', aliases: ['verma'] },
    { id: 'vermaBros', name: 'Verma Brothers', type: 'CUSTOMER', aliases: ['verma'] },
  ],
};

const line = (over: Partial<AiLine> = {}): AiLine => ({
  item: 'chana',
  quantity: '10',
  unit: 'bori',
  unitSize: null,
  rate: null,
  // Rates in these tests are per bori, said explicitly (an unsaid price unit is asked about).
  rateUnit: 'bori',
  amount: null,
  godown: 'Godown 1',
  toGodown: null,
  allocations: null,
  ...over,
});
const extraction = (over: Partial<AiExtraction>): AiExtraction =>
  aiExtractionSchema.parse({
    intent: 'SALE',
    party: null,
    lines: [line()],
    totalAmount: null,
    payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
    unclear: [],
    ...over,
  });

const fields = (r: ReturnType<typeof resolveExtraction>) =>
  'clarifications' in r ? r.clarifications.map((c) => `${c.field}:${c.reason}`) : [];

describe('matching', () => {
  it('normalizes honorifics and punctuation', () => {
    expect(normalizeForMatch('Sharma Ji,')).toBe('sharma');
    expect(normalizeForMatch('Ramesh bhai')).toBe('ramesh');
  });
  it('prefers exact matches and reports ties as ambiguous', () => {
    const c = [
      { id: 'a', names: ['Gupta General Store', 'gupta'] },
      { id: 'b', names: ['Gupta Traders'] },
    ];
    expect(matchByName('Gupta ji', c)).toEqual({ kind: 'unique', id: 'a' });
    expect(matchByName('Gupta Traders', c)).toEqual({ kind: 'unique', id: 'b' });
    expect(
      matchByName('store', [
        { id: 'x', names: ['A Store'] },
        { id: 'y', names: ['B Store'] },
      ]),
    ).toEqual({ kind: 'ambiguous', ids: ['x', 'y'] });
    expect(matchByName('Agarwal', c)).toEqual({ kind: 'none' });
  });
  it('matches godowns by number, ordinal, code and name', () => {
    for (const [m, id] of [
      ['Godown 2', 'g2'],
      ['godown number 1', 'g1'],
      ['G2', 'g2'],
      ['dusra godown', 'g2'],
      ['mandi wala godown', 'g1'],
    ] as const) {
      expect(matchGodown(m, snapshot.godowns), m).toEqual({ kind: 'unique', id });
    }
    expect(matchGodown('Godown 7', snapshot.godowns).kind).toBe('none');
  });
});

describe('resolver: never invents', () => {
  it('asks for a missing rate, godown and party instead of guessing', () => {
    const r = resolveExtraction(extraction({ lines: [line({ godown: null })] }), snapshot);
    expect(fields(r)).toEqual(['rate:MISSING', 'party:MISSING', 'godown:MISSING']);
  });

  it('asks for quantity and unit when not said', () => {
    const r = resolveExtraction(
      extraction({
        party: 'Gupta Traders',
        lines: [line({ quantity: null, unit: null, rate: '2500' })],
      }),
      snapshot,
    );
    expect(fields(r)).toEqual(['quantity:MISSING', 'unit:MISSING']);
  });

  it('proposes an unknown party as new (never picks another), and asks when ambiguous', () => {
    const unknown = resolveExtraction(
      extraction({ party: 'Agarwal ji', lines: [line({ rate: '2500' })] }),
      snapshot,
    );
    // Nobody is called Agarwal: a new customer is proposed for the preview, not chosen
    // from the existing parties and not created until the user confirms.
    expect(fields(unknown)).toEqual([]);
    expect(unknown.kind === 'TRANSACTION' && unknown.draft.partyId).toBe('new:p1');
    const ambiguous = resolveExtraction(
      extraction({ party: 'Verma', lines: [line({ rate: '2500' })] }),
      snapshot,
    );
    expect(fields(ambiguous)).toEqual(['party:AMBIGUOUS']);
    expect(
      'clarifications' in ambiguous && ambiguous.clarifications[0]!.options.map((o) => o.id),
    ).toEqual(['verma', 'vermaBros', '__new_party__']);
  });

  it('resolves "Sharma ji" by role: supplier for purchases, customer for sales', () => {
    const purchase = resolveExtraction(
      extraction({ intent: 'PURCHASE', party: 'Sharma ji', lines: [line({ rate: '2400' })] }),
      snapshot,
    );
    const sale = resolveExtraction(
      extraction({ intent: 'SALE', party: 'Sharma ji', lines: [line({ rate: '2400' })] }),
      snapshot,
    );
    expect(purchase.kind === 'TRANSACTION' && purchase.draft.partyId).toBe('sharmaAnaj');
    expect(sale.kind === 'TRANSACTION' && sale.draft.partyId).toBe('sharmaKirana');
  });

  it('asks the weight of a package not set up for the product, never another unit', () => {
    const r = resolveExtraction(
      extraction({ party: 'Gupta Traders', lines: [line({ unit: 'katta', rate: '1' })] }),
      snapshot,
    );
    expect(fields(r)).toEqual(['unitSize:MISSING']);
    const answered = resolveExtraction(
      extraction({ party: 'Gupta Traders', lines: [line({ unit: 'katta', rate: '1' })] }),
      snapshot,
      { lines: [{ unitSize: '30' }] },
    );
    expect(fields(answered)).toEqual([]);
    expect(answered.kind === 'TRANSACTION' && answered.draft.lines).toMatchObject([
      { unitId: 'katta', unitSize: '30' },
    ]);
  });

  it('rejects a weight unit not configured for the product', () => {
    const massOnly: typeof snapshot = {
      ...snapshot,
      units: snapshot.units.map((u) => ({
        ...u,
        kind: u.id === 'kg' || u.id === 'qtl' ? ('MASS' as const) : ('COUNT' as const),
      })),
      items: snapshot.items.map((i) => ({
        ...i,
        units: i.units.filter((u) => u.unitId !== 'qtl'),
      })),
    };
    const r = resolveExtraction(
      extraction({ party: 'Gupta Traders', lines: [line({ unit: 'quintal', rate: '1' })] }),
      massOnly,
    );
    expect(fields(r)).toEqual(['unit:NOT_CONFIGURED']);
  });

  it('uses answers to complete a draft, re-checking ids', () => {
    const x = extraction({
      party: 'Gupta Traders',
      lines: [line({ godown: null })],
      totalAmount: '25000',
      payment: { status: 'PARTIAL', amount: '2000', mode: 'CASH' },
    });
    expect(fields(resolveExtraction(x, snapshot))).toEqual(['godown:MISSING']);
    const answered = resolveExtraction(x, snapshot, { lines: [{ godownId: 'g1' }] });
    expect(answered.kind === 'TRANSACTION' && answered.clarifications).toEqual([]);
    const forged = resolveExtraction(x, snapshot, {
      lines: [{ godownId: 'other-business-godown' }],
    });
    expect(fields(forged)).toEqual(['godown:MISSING']);
  });
});

describe('resolver: deterministic conversions', () => {
  it('applies a stated bag size that differs from the configured one', () => {
    const r = resolveExtraction(
      extraction({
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
      }),
      snapshot,
    );
    expect(r.kind === 'TRANSACTION' && r.draft.lines).toEqual([
      {
        itemId: 'chana',
        godownId: 'g2',
        // The line keeps its 50 bori; each bori is 50 kg (not the usual 40), so 2,500 kg.
        quantity: '50',
        unitId: 'bori',
        unitSize: '50',
        rate: '4200',
        rateUnitId: 'qtl',
      },
    ]);
    expect(r.kind === 'TRANSACTION' && r.warnings.map((w) => w.code)).toEqual([
      'UNIT_SIZE_APPLIED',
      'PAYMENT_NOT_MENTIONED',
    ]);
  });

  it('keeps bori when the stated size equals the configured one', () => {
    const r = resolveExtraction(
      extraction({
        intent: 'PURCHASE',
        party: 'Sharma ji',
        lines: [line({ unitSize: { quantity: '40', unit: 'kg' }, rate: '2400' })],
      }),
      snapshot,
    );
    expect(r.kind === 'TRANSACTION' && (r.draft.lines as { unitId: string }[])[0]!.unitId).toBe(
      'bori',
    );
  });

  it('derives the rate from a stated total only when it divides exactly', () => {
    const exact = resolveExtraction(
      extraction({
        party: 'Gupta Traders',
        totalAmount: '25000',
        payment: { status: 'NONE', amount: null, mode: null },
      }),
      snapshot,
    );
    expect(exact.kind === 'TRANSACTION' && (exact.draft.lines as { rate: string }[])[0]!.rate).toBe(
      '2500',
    );
    expect(exact.kind === 'TRANSACTION' && exact.warnings.map((w) => w.code)).toEqual([
      'RATE_FROM_TOTAL',
    ]);

    const inexact = resolveExtraction(
      extraction({
        party: 'Gupta Traders',
        lines: [line({ quantity: '3' })],
        totalAmount: '10000',
      }),
      snapshot,
    );
    expect(fields(inexact)).toEqual(['rate:NOT_EXACT']);
  });

  it('sets a full payment to the engine-calculated total and asks for the mode if unsaid', () => {
    const noMode = resolveExtraction(
      extraction({
        lines: [line({ rate: '2500' })],
        payment: { status: 'FULL', amount: null, mode: null },
      }),
      snapshot,
    );
    expect(fields(noMode)).toEqual(['paymentMode:MISSING']);
    const cash = resolveExtraction(
      extraction({
        lines: [line({ rate: '2500' })],
        payment: { status: 'FULL', amount: null, mode: 'CASH' },
      }),
      snapshot,
    );
    expect(cash.kind === 'TRANSACTION' && cash.draft.payment).toEqual({
      amount: '25000.00',
      mode: 'CASH',
    });
    expect(cash.kind === 'TRANSACTION' && cash.draft.partyId).toBeUndefined(); // walk-in cash sale
  });

  it('warns when the stated total disagrees with rate × quantity', () => {
    const r = resolveExtraction(
      extraction({
        party: 'Gupta Traders',
        lines: [line({ rate: '2400' })],
        totalAmount: '25000',
        payment: { status: 'NONE', amount: null, mode: null },
      }),
      snapshot,
    );
    expect(r.kind === 'TRANSACTION' && r.warnings.map((w) => w.message)).toContain(
      'Calculated total ₹24000.00 differs from the stated ₹25000',
    );
  });
});

describe('resolver: other intents', () => {
  it('builds a transfer and refuses the same source and destination', () => {
    const ok = resolveExtraction(
      extraction({
        intent: 'STOCK_TRANSFER',
        lines: [line({ quantity: '20', toGodown: 'Godown 2' })],
      }),
      snapshot,
    );
    expect(ok.kind === 'TRANSACTION' && ok.draft).toEqual({
      type: 'STOCK_TRANSFER',
      lines: [
        { itemId: 'chana', fromGodownId: 'g1', toGodownId: 'g2', quantity: '20', unitId: 'bori' },
      ],
    });
    const same = resolveExtraction(
      extraction({ intent: 'STOCK_TRANSFER', lines: [line({ toGodown: 'G1' })] }),
      snapshot,
    );
    expect(fields(same)).toEqual(['toGodown:AMBIGUOUS']);
  });

  it('builds payments and asks for a missing amount', () => {
    const ok = resolveExtraction(
      extraction({
        intent: 'PAYMENT_IN',
        party: 'Gupta ji',
        lines: [],
        payment: { status: 'FULL', amount: '2500', mode: 'UPI' },
      }),
      snapshot,
    );
    expect(ok.kind === 'TRANSACTION' && ok.draft).toEqual({
      type: 'PAYMENT_IN',
      partyId: 'guptaGeneral',
      amount: '2500',
      mode: 'UPI',
    });
    const missing = resolveExtraction(
      extraction({
        intent: 'PAYMENT_OUT',
        party: 'Sharma ji',
        lines: [],
        payment: { status: 'FULL', amount: null, mode: 'CASH' },
      }),
      snapshot,
    );
    expect(fields(missing)).toEqual(['paymentAmount:MISSING']);
  });

  it('shares one godown across counted lines', () => {
    const r = resolveExtraction(
      extraction({
        intent: 'STOCK_COUNT',
        lines: [line({ quantity: '68' }), line({ item: 'arhar', quantity: '12', godown: null })],
      }),
      snapshot,
    );
    expect(r.kind === 'STOCK_COUNT' && r.lines.map((l) => [l.itemId, l.godownId])).toEqual([
      ['chana', 'g1'],
      ['toor', 'g1'],
    ]);
  });

  it('marks unknown intents unsupported', () => {
    expect(resolveExtraction(extraction({ intent: 'UNKNOWN' }), snapshot).kind).toBe('UNSUPPORTED');
  });
});

describe('Gemini adapter', () => {
  it('sends Gemini a schema without value matchers', () => {
    const json = JSON.stringify(RESPONSE_JSON_SCHEMA);
    for (const key of [
      '"pattern"',
      '"maxLength"',
      '"maxItems"',
      '"$schema"',
      '"additionalProperties"',
    ]) {
      expect(json).not.toContain(key);
    }
    expect(json).toContain('"enum"');
    expect(simplifyJsonSchema({ a: { pattern: 'x', type: 'string' } })).toEqual({
      a: { type: 'string' },
    });
  });

  it('maps provider errors to safe API errors', () => {
    const err = (status: number) =>
      new ApiError({ message: 'provider detail with secrets', status });
    expect(toAppError(err(429)).code).toBe('RATE_LIMITED');
    expect(toAppError(err(403)).code).toBe('AI_UNAVAILABLE');
    expect(toAppError(err(403)).message).not.toContain('secrets');
    expect(toAppError(err(503)).code).toBe('AI_UNAVAILABLE');
    expect(toAppError(Object.assign(new Error('x'), { name: 'TimeoutError' })).message).toMatch(
      /too long/,
    );
  });
});

describe('Gemini adapter error detection', () => {
  it('recognises SDK errors structurally, even from another module copy', () => {
    const foreign = Object.assign(new Error('quota'), { name: 'ApiError', status: 429 });
    expect(toAppError({ name: 'ApiError', status: 429, message: 'other realm' }).code).toBe(
      'RATE_LIMITED',
    );
    expect(toAppError(foreign).code).toBe('RATE_LIMITED');
    const overloaded = Object.assign(new Error('busy'), { name: 'ApiError', status: 503 });
    expect(toAppError(overloaded).code).toBe('AI_UNAVAILABLE');
  });
});
