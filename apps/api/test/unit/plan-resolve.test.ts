import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import { dec } from '../../src/domain/decimal.js';
import { buildPostingPlan, type PostingCatalog } from '../../src/domain/posting.js';
import { grossProfit, purchaseCost } from '../../src/domain/profit.js';
import { buildItemUnitFactors } from '../../src/domain/units.js';
import {
  mentionsDate,
  resolvePlan,
  type CatalogSnapshot,
} from '../../src/modules/voice/resolve.js';

// Chana: 1 bori = 40 kg, 1 katta = 30 kg, 1 quintal = 100 kg (base unit kg).
const snapshot: CatalogSnapshot = {
  units: [
    { id: 'kg', code: 'kg', name: 'Kilogram', nameHi: 'किलो', aliases: ['kilo'] },
    { id: 'qtl', code: 'quintal', name: 'Quintal', nameHi: 'क्विंटल', aliases: [] },
    { id: 'bori', code: 'bori', name: 'Bori', nameHi: 'बोरी', aliases: ['bora'] },
    { id: 'katta', code: 'katta', name: 'Katta', nameHi: 'कट्टा', aliases: [] },
  ],
  items: [
    {
      id: 'chana',
      name: 'Chana',
      nameHi: 'चना',
      aliases: [],
      isActive: true,
      baseUnitId: 'kg',
      units: [
        { unitId: 'kg', factor: '1' },
        { unitId: 'bori', factor: '40' },
        { unitId: 'katta', factor: '30' },
        { unitId: 'qtl', factor: '100' },
      ],
    },
  ],
  godowns: [
    { id: 'g1', code: 'G1', name: 'Mandi Road Godown', nameHi: null, isActive: true },
    { id: 'g2', code: 'G2', name: 'Station Road Godown', nameHi: null, isActive: true },
  ],
  parties: [
    { id: 'rameshKirana', name: 'Ramesh Kirana', type: 'CUSTOMER', aliases: ['ramesh'] },
    { id: 'omDalMill', name: 'Om Dal Mill', type: 'SUPPLIER', aliases: [] },
    { id: 'sharma', name: 'Sharma Kirana Store', type: 'CUSTOMER', aliases: [] },
    { id: 'bansal', name: 'Bansal Traders', type: 'BOTH', aliases: [] },
  ],
};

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
  payment: { status: 'NONE', amount: null, mode: null },
  ...over,
});
const plan = (operations: object[], question = 'NONE'): AiPlan =>
  aiPlanSchema.parse({ operations, question, unclear: [] });
const asks = (r: ReturnType<typeof resolvePlan>) =>
  r.clarifications.map((c) => `${c.operationIndex}:${c.field}:${c.reason}`);
const draftOf = (r: ReturnType<typeof resolvePlan>, i: number) => {
  const o = r.operations[i]!;
  return o.kind === 'TRANSACTION' ? o.draft : null;
};

const purchase = (over: object = {}) =>
  op({
    intent: 'PURCHASE',
    party: 'Om Dal Mill',
    lines: [line({ quantity: '5', rate: '71', rateUnit: 'bori', godown: 'Godown 1' })],
    ...over,
  });

describe('rates and units', () => {
  it('J: ₹71 per bori on 20 kg bags is 5 × ₹71 = ₹355, stock 100 kg', () => {
    const r = resolvePlan(
      plan([
        purchase({
          lines: [
            line({
              quantity: '5',
              unitSize: { quantity: '20', unit: 'kg' },
              rate: '71',
              rateUnit: 'bori',
              godown: 'Godown 1',
            }),
          ],
        }),
      ]),
      snapshot,
    );
    expect(asks(r)).toEqual([]);
    const lines = draftOf(r, 0)!.lines;
    expect(lines).toEqual([
      {
        itemId: 'chana',
        godownId: 'g1',
        quantity: '5',
        unitId: 'bori',
        unitSize: '20',
        rate: '71',
        rateUnitId: 'bori',
      },
    ]);
    // The posting engine agrees: ₹355 and 100 kg (not ₹177.50 from the usual 40 kg bori).
    const catalog: PostingCatalog = {
      items: new Map(
        snapshot.items.map((i) => [i.id, { ...buildItemUnitFactors(i), isActive: true }]),
      ),
      godownIds: new Set(['g1', 'g2']),
      parties: new Map([['omDalMill', { id: 'omDalMill', name: 'Om Dal Mill', type: 'SUPPLIER' }]]),
    };
    const posting = buildPostingPlan(
      { type: 'PURCHASE', partyId: 'omDalMill', lines: lines as never },
      catalog,
    );
    expect(posting.totalAmount.toFixed(2)).toBe('355.00');
    expect(posting.lines[0]!.quantityBase.toFixed(3)).toBe('100.000');
  });

  it('K: a rate per kg is charged on the kilograms', () => {
    const r = resolvePlan(
      plan([
        purchase({ lines: [line({ quantity: '5', rate: '62', rateUnit: 'kilo', godown: 'G1' })] }),
      ]),
      snapshot,
    );
    expect(draftOf(r, 0)!.lines).toEqual([
      expect.objectContaining({ quantity: '5', unitId: 'bori', rate: '62', rateUnitId: 'kg' }),
    ]);
  });

  it('L: asks when the price unit of a bag quantity is not said, then uses the answer', () => {
    const x = plan([purchase({ lines: [line({ quantity: '5', rate: '71', godown: 'G1' })] })]);
    const r = resolvePlan(x, snapshot);
    expect(asks(r)).toEqual(['0:rate:AMBIGUOUS']);
    expect(r.clarifications[0]!.options[0]).toEqual({ id: 'bori', label: 'bori' }); // spoken unit first
    const answered = resolvePlan(x, snapshot, {
      operations: [{ lines: [{ rateUnitId: 'bori' }] }],
    });
    expect(asks(answered)).toEqual([]);
    expect(draftOf(answered, 0)!.lines).toEqual([
      expect.objectContaining({ rate: '71', rateUnitId: 'bori' }),
    ]);
  });

  it('a price for kilograms spoken in kg needs no question', () => {
    const r = resolvePlan(
      plan([
        purchase({ lines: [line({ quantity: '50', unit: 'kilo', rate: '62', godown: 'G1' })] }),
      ]),
      snapshot,
    );
    expect(asks(r)).toEqual([]);
  });
});

describe('godown allocations', () => {
  const split = (allocations: object[], quantity = '5') =>
    plan([
      purchase({
        lines: [line({ quantity, rate: '71', rateUnit: 'bori', godown: null, allocations })],
      }),
    ]);

  it('C: one purchase split 3 bori to G2 and 2 bori to G1 becomes two lines', () => {
    const r = resolvePlan(
      split([
        { quantity: '3', godown: 'Godown 2' },
        { quantity: '2', godown: 'Godown 1' },
      ]),
      snapshot,
    );
    expect(asks(r)).toEqual([]);
    expect(
      (draftOf(r, 0)!.lines as { godownId: string; quantity: string }[]).map((l) => [
        l.godownId,
        l.quantity,
      ]),
    ).toEqual([
      ['g2', '3'],
      ['g1', '2'],
    ]);
  });

  it('N: a split that does not add up to the quantity is questioned, not posted', () => {
    const r = resolvePlan(
      split([
        { quantity: '3', godown: 'Godown 2' },
        { quantity: '3', godown: 'Godown 1' },
      ]),
      snapshot,
    );
    expect(asks(r)).toEqual(['0:allocation:MISMATCH']);
    expect(r.clarifications[0]!.params).toEqual({ allocated: '6', quantity: '5' });
  });

  it('asks per allocation when its godown is unknown', () => {
    const r = resolvePlan(
      split([
        { quantity: '3', godown: 'Godown 7' },
        { quantity: '2', godown: 'Godown 1' },
      ]),
      snapshot,
    );
    expect(r.clarifications.map((c) => [c.field, c.reason, c.allocationIndex])).toEqual([
      ['godown', 'NOT_FOUND', 0],
    ]);
  });
});

describe('numbers the AI reports must have been said', () => {
  // Live Gemini once answered "10 bori … 6 G1, 6 G2" with quantity "12": a silent correction.
  const silentlyFixed = plan([
    purchase({
      lines: [
        line({
          quantity: '12',
          rate: '9000',
          rateUnit: 'quintal',
          allocations: [
            { quantity: '6', godown: 'G1' },
            { quantity: '6', godown: 'G2' },
          ],
        }),
      ],
    }),
  ]);
  const text =
    'Om Dal Mill se 10 bori chana kharida 9000 rupaye quintal, 6 bori G1 mein aur 6 bori G2 mein';

  it('asks for the total when the split total was never said', () => {
    const r = resolvePlan(silentlyFixed, snapshot, undefined, { text });
    expect(asks(r)).toEqual(['0:allocation:MISMATCH']);
    expect(r.clarifications[0]!.params).toEqual({ allocated: '12', quantity: '?' });
    // The user says 10: now the split visibly does not add up.
    const answered = resolvePlan(
      silentlyFixed,
      snapshot,
      { operations: [{ lines: [{ quantity: '10' }] }] },
      { text },
    );
    expect(asks(answered)).toEqual(['0:allocation:MISMATCH']);
    expect(answered.clarifications[0]!.params).toMatchObject({ allocated: '12', quantity: '10' });
  });

  it('accepts a total that was said, in digits or Devanagari digits', () => {
    expect(
      asks(
        resolvePlan(silentlyFixed, snapshot, undefined, {
          text: text.replace('10 bori', '12 bori'),
        }),
      ),
    ).toEqual([]);
    expect(
      asks(
        resolvePlan(silentlyFixed, snapshot, undefined, {
          text: text.replace('10 bori', '१२ बोरी'),
        }),
      ),
    ).toEqual([]);
  });

  it('treats "0 bori" and "₹0" as not said', () => {
    const zero = resolvePlan(
      plan([
        op({
          party: 'Sharma Kirana Store',
          lines: [line({ quantity: '0', rate: '0', godown: 'G1' })],
        }),
      ]),
      snapshot,
    );
    expect(asks(zero)).toEqual(['0:quantity:MISSING']);
  });
});

describe('entries for an earlier day', () => {
  it('"kal becha tha" is dated yesterday and flagged; nothing beyond 30 days or in the future', () => {
    const sale = (daysAgo: string | null) =>
      resolvePlan(
        plan([
          op({
            party: 'Sharma Kirana Store',
            daysAgo,
            lines: [line({ quantity: '1', rate: '85', rateUnit: 'bori', godown: 'G1' })],
          }),
        ]),
        snapshot,
      );
    const yesterday = sale('1');
    const at = Date.parse(draftOf(yesterday, 0)!.occurredAt as string);
    expect(Math.round((Date.now() - at) / 3600_000)).toBe(24);
    expect(yesterday.warnings.map((w) => w.code)).toContain('BACKDATED');
    // The label is yesterday's date in India (UTC+5:30), whatever the server's clock zone.
    const istYesterday = new Date(Date.now() - 24 * 3600_000 + 330 * 60_000)
      .toISOString()
      .slice(0, 10);
    expect(yesterday.warnings.find((w) => w.code === 'BACKDATED')!.params!.date).toBe(istYesterday);
    expect(draftOf(sale(null), 0)!.occurredAt).toBeUndefined();
    expect(draftOf(sale('0'), 0)!.occurredAt).toBeUndefined();
    expect(draftOf(sale('45'), 0)!.occurredAt).toBeUndefined();
  });
});

describe('the same step twice', () => {
  it('flags a repeated sentence on the later step, keeping both for the user to decide', () => {
    const once = op({
      party: 'Sharma Kirana Store',
      lines: [line({ quantity: '2', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
    });
    const r = resolvePlan(plan([once, once]), snapshot);
    expect(r.operations).toHaveLength(2);
    expect(r.warnings.filter((w) => w.code === 'DUPLICATE_STEP')).toEqual([
      expect.objectContaining({ operationIndex: 1, params: { step: '1' } }),
    ]);
  });
});

describe('several operations in one command', () => {
  const exact = () =>
    plan(
      [
        op({
          intent: 'PURCHASE',
          party: 'रमेश',
          lines: [
            line({
              item: 'चने',
              quantity: '5',
              unit: 'बोरी',
              unitSize: { quantity: '20', unit: 'kg' },
              rate: '71',
              rateUnit: 'बोरी',
              allocations: [
                { quantity: '3', godown: 'Godown 2' },
                { quantity: '2', godown: 'Godown 1' },
              ],
            }),
          ],
          payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
        }),
        op({ party: 'अद्विक', lines: [line({ quantity: '1', rate: '85', godown: 'Godown 2' })] }),
        op({ party: 'Akshat', lines: [line({ quantity: '2', rate: '95', godown: 'Godown 1' })] }),
      ],
      'PROFIT',
    );

  it('D/E/F: purchase from a new supplier and sales to new customers, all resolved', () => {
    const r = resolvePlan(exact(), snapshot);
    // "रमेश" only matches Ramesh Kirana, a CUSTOMER: for a purchase that is asked, not used.
    expect(asks(r)).toEqual(['0:party:OTHER_ROLE']);
    expect(r.clarifications[0]!.options[0]!.id).toBe('__new_party__');
    expect(r.clarifications[0]!.options.map((o) => o.id)).not.toContain('rameshKirana');

    // The user chooses "add Ramesh as a new supplier".
    const ok = resolvePlan(exact(), snapshot, { operations: [{ newParty: true }] });
    expect(asks(ok)).toEqual([]);
    expect(ok.question).toBe('PROFIT');
    expect(ok.newParties).toEqual([
      { ref: 'p1', name: 'Ramesh', type: 'SUPPLIER', aliases: ['रमेश'] },
      { ref: 'p2', name: 'Advik', type: 'CUSTOMER', aliases: ['अद्विक'] },
      { ref: 'p3', name: 'Akshat', type: 'CUSTOMER', aliases: [] },
    ]);
    expect([0, 1, 2].map((i) => draftOf(ok, i)!.partyId)).toEqual(['new:p1', 'new:p2', 'new:p3']);
    // Sales reuse the purchase's 20 kg bag and per-bori price.
    expect(draftOf(ok, 1)!.lines).toEqual([
      {
        itemId: 'chana',
        godownId: 'g2',
        quantity: '1',
        unitId: 'bori',
        unitSize: '20',
        rate: '85',
        rateUnitId: 'bori',
      },
    ]);
    expect(draftOf(ok, 2)!.lines).toEqual([
      {
        itemId: 'chana',
        godownId: 'g1',
        quantity: '2',
        unitId: 'bori',
        unitSize: '20',
        rate: '95',
        rateUnitId: 'bori',
      },
    ]);
    expect(ok.warnings.map((w) => `${w.operationIndex}:${w.code}`)).toEqual(
      expect.arrayContaining(['1:UNIT_SIZE_REUSED', '1:RATE_UNIT_FROM_COMMAND', '0:NEW_PARTY']),
    );
  });

  it('lets the user rename a proposed party before it is created', () => {
    const r = resolvePlan(exact(), snapshot, {
      operations: [{ newParty: true, newPartyName: 'Ramesh Kisan' }],
    });
    expect(r.newParties[0]).toMatchObject({ name: 'Ramesh Kisan', type: 'SUPPLIER' });
  });

  it('G: existing parties are still matched (Hindi or English), never duplicated', () => {
    const r = resolvePlan(
      plan([
        purchase({ party: 'ओम दाल मिल' }),
        op({
          party: 'शर्मा किराना स्टोर',
          lines: [line({ quantity: '1', rate: '85', godown: 'G1' })],
        }),
      ]),
      snapshot,
    );
    expect(asks(r)).toEqual([]);
    expect(r.newParties).toEqual([]);
    expect([draftOf(r, 0)!.partyId, draftOf(r, 1)!.partyId]).toEqual(['omDalMill', 'sharma']);
  });

  it('a party named twice in one command is one new party, BOTH if it buys and sells', () => {
    const r = resolvePlan(
      plan([
        purchase({ party: 'Advik' }),
        op({ party: 'अद्विक', lines: [line({ quantity: '1', rate: '85', godown: 'G1' })] }),
      ]),
      snapshot,
    );
    expect(r.newParties).toEqual([{ ref: 'p1', name: 'Advik', type: 'BOTH', aliases: ['अद्विक'] }]);
    expect([draftOf(r, 0)!.partyId, draftOf(r, 1)!.partyId]).toEqual(['new:p1', 'new:p1']);
  });

  it('I: a misspelling still matches; a merely similar name is asked about, never chosen', () => {
    const sale = (party: string) =>
      resolvePlan(
        plan([
          op({
            party,
            lines: [line({ quantity: '1', rate: '85', rateUnit: 'bori', godown: 'G1' })],
          }),
        ]),
        snapshot,
      );
    // Spelling slips in every word, same consonants: confident.
    expect(draftOf(sale('Sharma Kirna Stor'), 0)!.partyId).toBe('sharma');
    // "Sharka" is one letter from "Sharma" but a different sound: suggested, not picked.
    const similar = sale('Sharka Kirana Store');
    expect(asks(similar)).toEqual(['0:party:NOT_FOUND']);
    expect(similar.clarifications[0]!.options.slice(0, 2).map((o) => o.id)).toEqual([
      '__new_party__',
      'sharma',
    ]);
    expect(similar.newParties).toEqual([]);
  });

  it('Section 10: separate Hinglish commands with katta', () => {
    const buy = resolvePlan(
      plan([
        purchase({
          party: 'Ramesh',
          lines: [
            line({
              quantity: '5',
              unit: 'katta',
              allocations: [
                { quantity: '3', godown: 'G2' },
                { quantity: '2', godown: 'G1' },
              ],
            }),
          ],
        }),
      ]),
      snapshot,
      { operations: [{ newParty: true }] },
    );
    // No price was said: asked, never invented.
    expect(asks(buy)).toEqual(['0:rate:MISSING']);
    const sell = resolvePlan(
      plan([
        op({
          party: 'Advik',
          lines: [
            line({
              quantity: '1',
              unit: 'katta',
              godown: 'Godown 2',
              rate: '85',
              rateUnit: 'katta',
            }),
          ],
        }),
      ]),
      snapshot,
    );
    expect(asks(sell)).toEqual([]);
    expect(sell.newParties[0]).toMatchObject({ name: 'Advik', type: 'CUSTOMER' });
    const question = resolvePlan(plan([], 'PROFIT'), snapshot);
    expect(question.operations).toEqual([]);
    expect(question.question).toBe('PROFIT');
  });

  it('S: a single ordinary command resolves exactly as before', () => {
    const r = resolvePlan(
      aiPlanSchema.parse({ operations: [purchase()], question: 'NONE', unclear: [] }),
      snapshot,
    );
    expect(asks(r)).toEqual([]);
    expect(r.newParties).toEqual([]);
    expect(draftOf(r, 0)).toMatchObject({ type: 'PURCHASE', partyId: 'omDalMill' });
  });
});

describe('R: gross profit', () => {
  const cost = purchaseCost(
    [
      { quantityBase: dec('60'), amount: dec('213') },
      { quantityBase: dec('40'), amount: dec('142') },
    ],
    'step 1',
  )!;

  it('costs sold goods at the latest purchase cost per kg', () => {
    expect(cost.costPerBase.toString()).toBe('3.55');
    const p = grossProfit([
      { itemId: 'chana', quantityBase: dec('20'), amount: dec('85'), cost },
      { itemId: 'chana', quantityBase: dec('40'), amount: dec('190'), cost },
    ]);
    expect(p.revenue.toFixed(2)).toBe('275.00');
    expect(p.costOfGoodsSold.toFixed(2)).toBe('213.00');
    expect(p.grossProfit?.toFixed(2)).toBe('62.00');
    expect(p.complete).toBe(true);
  });

  it('reports missing cost instead of guessing a profit', () => {
    const p = grossProfit([
      { itemId: 'chana', quantityBase: dec('20'), amount: dec('85'), cost },
      { itemId: 'cheeni', quantityBase: dec('50'), amount: dec('2000'), cost: null },
    ]);
    expect(p.grossProfit).toBeNull();
    expect(p.complete).toBe(false);
    expect(p.missingCostItemIds).toEqual(['cheeni']);
    expect(p.profitOnCostedSales.toFixed(2)).toBe('14.00'); // 85 − 20 × 3.55
  });
});

describe('"aadha cash aadha udhaar"', () => {
  const halfPaid = (count: number) =>
    plan(
      Array.from({ length: count }, () =>
        op({
          party: 'Sharma Kirana Store',
          lines: [line({ quantity: '4', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
          payment: { status: 'PARTIAL', amount: null, mode: 'CASH' },
        }),
      ),
    );
  const text = 'Sharma Kirana Store ko G1 se 4 bori chana 2600 bori, aadha cash aadha udhaar';

  it('records half the bill as paid, with a warning, in a single-entry command', () => {
    const r = resolvePlan(halfPaid(1), snapshot, undefined, { text });
    expect(asks(r)).toEqual([]);
    const o = r.operations[0]!;
    expect(o.kind === 'TRANSACTION' && o.draft.payment).toEqual({
      amount: '5200.00',
      mode: 'CASH',
    });
    expect(o.kind === 'TRANSACTION' && o.warnings.map((w) => w.code)).toContain('HALF_PAID');
  });

  it('still asks when it is unclear which entry was half paid, or half was never said', () => {
    expect(asks(resolvePlan(halfPaid(2), snapshot, undefined, { text }))).toEqual([
      '0:paymentAmount:MISSING',
      '1:paymentAmount:MISSING',
    ]);
    expect(
      asks(
        resolvePlan(halfPaid(1), snapshot, undefined, {
          text: 'Sharma Kirana Store ko 4 bori chana, thoda cash diya',
        }),
      ),
    ).toEqual(['0:paymentAmount:MISSING']);
  });
});

describe('a garbled party name from the AI', () => {
  const garbled = (intent: string) =>
    plan([
      op({
        intent,
        party: 'शरृडशरृणशरृड',
        lines: [line({ quantity: '3', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
      }),
    ]);

  it('uses the one party whose full name was said', () => {
    const r = resolvePlan(garbled('SALE'), snapshot, undefined, {
      text: 'शर्मा किराना स्टोर को जी1 से 3 बोरी चना 2600 रुपये बोरी बेचा',
    });
    expect(asks(r)).toEqual([]);
    expect(draftOf(r, 0)).toMatchObject({ partyId: 'sharma' });
  });

  it('still asks when no full party name was said', () => {
    const r = resolvePlan(garbled('SALE'), snapshot, undefined, {
      text: 'शर्मा जी को जी1 से 3 बोरी चना 2600 रुपये बोरी बेचा',
    });
    expect(asks(r)).toEqual(['0:party:NOT_FOUND']);
  });
});

describe('dates', () => {
  const dated = (daysAgo: string | null) =>
    plan([
      op({
        party: 'Sharma Kirana Store',
        daysAgo,
        lines: [line({ quantity: '1', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
      }),
    ]);
  const warnings = (r: ReturnType<typeof resolvePlan>) => {
    const o = r.operations[0]!;
    return o.kind === 'TRANSACTION' ? o.warnings.map((w) => w.code) : [];
  };

  it('never records a date older than 30 days as today: it asks', () => {
    const r = resolvePlan(dated('45'), snapshot);
    expect(asks(r)).toEqual(['0:date:TOO_OLD']);
    expect(r.clarifications[0]!.params).toEqual({ days: '45', max: '30' });
    const answered = resolvePlan(dated('45'), snapshot, { operations: [{ daysAgo: '3' }] });
    expect(asks(answered)).toEqual([]);
    expect(warnings(answered)).toContain('BACKDATED');
    const today = resolvePlan(dated('45'), snapshot, { operations: [{ daysAgo: '0' }] });
    expect(asks(today)).toEqual([]);
    expect(draftOf(today, 0)).not.toHaveProperty('occurredAt');
  });

  it('asks when a date was said but the AI did not count it', () => {
    const text = 'pichhle mahine 2 tarikh ko Sharma Kirana Store ko G1 se 1 bori chana 2600 bori';
    expect(asks(resolvePlan(dated(null), snapshot, undefined, { text }))).toEqual([
      '0:date:MISSING',
    ]);
    expect(asks(resolvePlan(dated('26'), snapshot, undefined, { text }))).toEqual([]);
  });

  it('notices spoken dates, not ordinary commands', () => {
    for (const said of [
      '2 tarikh ko becha',
      '15 November ko',
      'pichhle somvaar',
      '3 din pehle',
      'पिछले हफ्ते',
      '5 दिन पहले',
      '2nd ko',
      'last week',
    ])
      expect(mentionsDate(said), said).toBe(true);
    for (const said of [
      'Sharma Kirana Store ko 2 bori chana becha',
      'kal paise dega',
      'Gupta ji ne 5000 diye',
      'G1 se G2 mein 10 bori gehun',
      'शर्मा जी को 3 बोरी चना',
    ])
      expect(mentionsDate(said), said).toBe(false);
  });
});
