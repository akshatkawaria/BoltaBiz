import { aiPlanSchema, type AiPlan } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import { resolvePlan, type CatalogSnapshot } from '../../src/modules/voice/resolve.js';

/** Packaging sizes and sale sources shared across the steps of one dictated command. */
const units = [
  { id: 'kg', code: 'kg', name: 'Kilogram', nameHi: 'किलो', aliases: ['kilo'], kind: 'MASS' },
  { id: 'bori', code: 'bori', name: 'Bori', nameHi: 'बोरी', aliases: ['bora'], kind: 'COUNT' },
] as CatalogSnapshot['units'];
const item = (id: string, name: string, sizes: { factor: string; isDefault?: boolean }[]) => ({
  id,
  name,
  nameHi: null,
  aliases: [],
  isActive: true,
  baseUnitId: 'kg',
  units: [
    { unitId: 'kg', factor: '1' },
    ...sizes.map((s) => ({ unitId: 'bori', factor: s.factor, isDefault: s.isDefault ?? true })),
  ],
});
const snapshotWith = (chawal: { factor: string; isDefault?: boolean }[]): CatalogSnapshot => ({
  units,
  items: [item('chawal', 'Chawal', chawal), item('chana', 'Chana', [{ factor: '40' }])],
  godowns: [
    { id: 'g1', code: 'G1', name: 'Mandi Road', nameHi: null, isActive: true },
    { id: 'g2', code: 'G2', name: 'Station Road', nameHi: null, isActive: true },
  ],
  parties: [
    { id: 'suraj', name: 'Suraj', type: 'SUPPLIER', aliases: [] },
    { id: 'advik', name: 'Advik', type: 'CUSTOMER', aliases: [] },
    { id: 'akshat', name: 'Akshat', type: 'CUSTOMER', aliases: [] },
  ],
});

const line = (over: object) => ({
  item: 'chawal',
  quantity: '1',
  unit: 'bori',
  unitSize: null,
  rate: null,
  rateUnit: 'bori',
  amount: null,
  godown: null,
  toGodown: null,
  allocations: null,
  ...over,
});
const op = (intent: string, party: string, lines: object[]) => ({
  intent,
  party,
  lines,
  totalAmount: null,
  daysAgo: null,
  payment: { status: 'FULL', amount: null, mode: 'CASH' },
});
const plan = (operations: object[]): AiPlan =>
  aiPlanSchema.parse({ operations, question: 'NONE', unclear: [] });

/** The user's command: buy 5 bori into G1, sell 3 to Advik and 1 to Akshat (godowns unsaid). */
const suraj = (saleGodown: string | null = null) =>
  plan([
    op('PURCHASE', 'Suraj', [line({ quantity: '5', rate: '2400', godown: 'G1' })]),
    op('SALE', 'Advik', [line({ quantity: '3', rate: '2600', godown: saleGodown })]),
    op('SALE', 'Akshat', [line({ quantity: '1', rate: '3000', godown: saleGodown })]),
  ]);
const asks = (r: ReturnType<typeof resolvePlan>) =>
  r.clarifications.map((c) => `${c.operationIndex}:${c.field}:${c.reason}`);
const lines = (r: ReturnType<typeof resolvePlan>, i: number) => {
  const o = r.operations[i]!;
  return o.kind === 'TRANSACTION' ? (o.draft.lines as Record<string, unknown>[]) : null;
};
const both = (godownId: string) => ({
  operations: [{}, { lines: [{ godownId }] }, { lines: [{ godownId }] }],
});

describe('package sizes', () => {
  it('A: one set-up size is used without asking', () => {
    const r = resolvePlan(suraj('G1'), snapshotWith([{ factor: '50' }]));
    expect(asks(r)).toEqual([]);
    expect(lines(r, 0)).toEqual([
      {
        itemId: 'chawal',
        godownId: 'g1',
        quantity: '5',
        unitId: 'bori',
        rate: '2400',
        rateUnitId: 'bori',
      },
    ]);
    expect(r.newSizes).toEqual([]);
  });

  it('B: no size set up — asks the weight ONCE for every step, then offers to save it', () => {
    const snapshot = snapshotWith([]);
    const r = resolvePlan(suraj('G1'), snapshot);
    expect(asks(r)).toEqual(['0:unitSize:MISSING']);
    expect(r.clarifications[0]!.params).toMatchObject({ unit: 'bori', item: 'Chawal', base: 'kg' });
    expect(r.clarifications[0]!.appliesTo).toEqual([
      { operationIndex: 0, lineIndex: 0 },
      { operationIndex: 1, lineIndex: 0 },
      { operationIndex: 2, lineIndex: 0 },
    ]);
    const answered = resolvePlan(suraj('G1'), snapshot, {
      operations: [{ lines: [{ unitSize: '50' }] }],
    });
    expect(asks(answered)).toEqual([]);
    for (const i of [0, 1, 2]) expect(lines(answered, i)![0]).toMatchObject({ unitSize: '50' });
    expect(answered.newSizes).toEqual([{ itemId: 'chawal', unitId: 'bori', factor: '50' }]);
  });

  it('C: several set-up sizes — asks which one, once, offering only those sizes', () => {
    const snapshot = snapshotWith([{ factor: '50' }, { factor: '30', isDefault: false }]);
    const r = resolvePlan(suraj('G1'), snapshot);
    expect(asks(r)).toEqual(['0:unitSize:AMBIGUOUS']);
    expect(r.clarifications[0]!.options.map((o) => o.id)).toEqual(['50', '30']);
    const thirty = resolvePlan(suraj('G1'), snapshot, {
      operations: [{ lines: [{ unitSize: '30' }] }],
    });
    expect(asks(thirty)).toEqual([]);
    expect(lines(thirty, 2)![0]).toMatchObject({ unitSize: '30' });
    expect(thirty.newSizes).toEqual([]);
  });

  it('D: a one-off size overrides the default for that command only, with a warning', () => {
    const x = plan([
      op('PURCHASE', 'Suraj', [
        line({
          quantity: '5',
          rate: '2400',
          godown: 'G1',
          unitSize: { quantity: '40', unit: 'kilo' },
        }),
      ]),
    ]);
    const r = resolvePlan(x, snapshotWith([{ factor: '50' }]));
    expect(asks(r)).toEqual([]);
    expect(lines(r, 0)![0]).toMatchObject({ unitSize: '40' });
    expect(r.warnings.map((w) => w.code)).toContain('UNIT_SIZE_APPLIED');
    expect(r.newSizes).toEqual([]);
  });

  it('keeps sizes per product: chana keeps its own 40 kg bori', () => {
    const x = plan([
      op('PURCHASE', 'Suraj', [
        line({ quantity: '5', rate: '2400', godown: 'G1' }),
        line({ item: 'chana', quantity: '2', rate: '2600', godown: 'G1' }),
      ]),
    ]);
    const r = resolvePlan(x, snapshotWith([]), { operations: [{ lines: [{ unitSize: '50' }] }] });
    expect(asks(r)).toEqual([]);
    expect(lines(r, 0)).toMatchObject([{ unitSize: '50' }, { itemId: 'chana' }]);
    expect(lines(r, 0)![1]).not.toHaveProperty('unitSize');
  });

  it('a line that names a different size keeps it', () => {
    const x = plan([
      op('PURCHASE', 'Suraj', [line({ quantity: '5', rate: '2400', godown: 'G1' })]),
      op('SALE', 'Advik', [
        line({
          quantity: '3',
          rate: '2600',
          godown: 'G1',
          unitSize: { quantity: '30', unit: 'kg' },
        }),
      ]),
    ]);
    const r = resolvePlan(x, snapshotWith([]), { operations: [{ lines: [{ unitSize: '50' }] }] });
    expect(lines(r, 0)![0]).toMatchObject({ unitSize: '50' });
    expect(lines(r, 1)![0]).toMatchObject({ unitSize: '30' });
  });
});

describe('where sales come from', () => {
  const snapshot = snapshotWith([{ factor: '50' }]);

  it('asks ONE question for all sales without a godown, even when the purchase went to G1', () => {
    const r = resolvePlan(suraj(), snapshot);
    expect(asks(r)).toEqual(['1:godown:MISSING']);
    const q = r.clarifications[0]!;
    expect(q.params).toEqual({ parties: 'Advik|Akshat', count: '2' });
    expect(q.appliesTo).toEqual([
      { operationIndex: 1, lineIndex: 0, party: 'Advik' },
      { operationIndex: 2, lineIndex: 0, party: 'Akshat' },
    ]);
    expect(q.options.map((o) => o.id)).toEqual(['g1', 'g2']);
  });

  it('applies "dono Godown 1 se" to both sales', () => {
    const r = resolvePlan(suraj(), snapshot, both('g1'));
    expect(asks(r)).toEqual([]);
    expect(lines(r, 1)![0]).toMatchObject({ godownId: 'g1' });
    expect(lines(r, 2)![0]).toMatchObject({ godownId: 'g1' });
  });

  it('applies different godowns to each sale', () => {
    const r = resolvePlan(suraj(), snapshot, {
      operations: [{}, { lines: [{ godownId: 'g1' }] }, { lines: [{ godownId: 'g2' }] }],
    });
    expect(asks(r)).toEqual([]);
    expect(lines(r, 1)![0]).toMatchObject({ godownId: 'g1' });
    expect(lines(r, 2)![0]).toMatchObject({ godownId: 'g2' });
  });

  it('one sale without a godown gets the ordinary question; a said godown is never asked', () => {
    const one = plan([
      op('PURCHASE', 'Suraj', [line({ quantity: '5', rate: '2400', godown: 'G1' })]),
      op('SALE', 'Advik', [line({ quantity: '3', rate: '2600' })]),
      op('SALE', 'Akshat', [line({ quantity: '1', rate: '3000', godown: 'G2' })]),
    ]);
    const r = resolvePlan(one, snapshot);
    expect(asks(r)).toEqual(['1:godown:MISSING']);
    expect(r.clarifications[0]!.appliesTo).toBeUndefined();
    expect(asks(resolvePlan(suraj('G1'), snapshot))).toEqual([]);
  });

  it('asks both shared questions together, each once', () => {
    expect(asks(resolvePlan(suraj(), snapshotWith([])))).toEqual([
      '0:unitSize:MISSING',
      '1:godown:MISSING',
    ]);
  });
});

describe('an unclear product said in several steps', () => {
  const withBasmati = (chawal: { factor: string }[]): CatalogSnapshot => {
    const s = snapshotWith(chawal);
    return {
      ...s,
      items: [
        ...s.items,
        { ...item('basmati', 'Basmati Chawal', [{ factor: '25' }]), aliases: ['chawal', 'rice'] },
      ],
    };
  };

  it('"chawal" is the product named Chawal, not one that only has it as an alias', () => {
    const r = resolvePlan(suraj('G1'), withBasmati([{ factor: '50' }]));
    expect(asks(r)).toEqual([]);
    expect(lines(r, 2)![0]).toMatchObject({ itemId: 'chawal' });
  });

  it('a product that is still unclear is asked about ONCE for every step', () => {
    const rice = plan([
      op('PURCHASE', 'Suraj', [line({ item: 'rice', quantity: '5', rate: '2400', godown: 'G1' })]),
      op('SALE', 'Advik', [line({ item: 'rice', quantity: '3', rate: '2600', godown: 'G1' })]),
    ]);
    const s = withBasmati([{ factor: '50' }]);
    s.items = s.items.map((i) => (i.id === 'chawal' ? { ...i, aliases: ['rice'] } : i));
    const r = resolvePlan(rice, s);
    expect(asks(r)).toEqual(['0:item:AMBIGUOUS']);
    expect(r.clarifications[0]!.appliesTo).toEqual([
      { operationIndex: 0, lineIndex: 0 },
      { operationIndex: 1, lineIndex: 0 },
    ]);
    const answered = resolvePlan(rice, s, {
      operations: [{ lines: [{ itemId: 'chawal' }] }, { lines: [{ itemId: 'chawal' }] }],
    });
    expect(asks(answered)).toEqual([]);
  });
});
