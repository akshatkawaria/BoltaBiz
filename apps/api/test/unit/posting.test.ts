import { postTransactionInputSchema, type PostTransactionInput } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import { dec, sum } from '../../src/domain/decimal.js';
import {
  aggregateStockDeltas,
  buildPostingPlan,
  lineAmount,
  projectStock,
  runningBalances,
  stockKey,
  type PostingCatalog,
} from '../../src/domain/posting.js';
import { buildItemUnitFactors } from '../../src/domain/units.js';

const item = (id: string, name: string, bori: string, isActive = true) => ({
  ...buildItemUnitFactors({
    id,
    name,
    baseUnitId: 'kg',
    units: [
      { unitId: 'kg', factor: '1' },
      { unitId: 'bori', factor: bori },
      { unitId: 'quintal', factor: '100' },
    ],
  }),
  isActive,
});

const catalog: PostingCatalog = {
  items: new Map([
    ['chana', item('chana', 'Chana', '40')],
    ['cheeni', item('cheeni', 'Cheeni', '50')],
    ['old', item('old', 'Old Item', '50', false)],
  ]),
  godownIds: new Set(['g1', 'g2']),
  parties: new Map([
    ['sharma', { id: 'sharma', name: 'Sharma Kirana', type: 'CUSTOMER' as const }],
    ['om', { id: 'om', name: 'Om Dal Mill', type: 'SUPPLIER' as const }],
    ['bansal', { id: 'bansal', name: 'Bansal Traders', type: 'BOTH' as const }],
  ]),
};

const plan = (input: PostTransactionInput) =>
  buildPostingPlan(postTransactionInputSchema.parse(input), catalog);

describe('purchase', () => {
  it('records quantities in base units and adds stock to the destination godown', () => {
    const p = plan({
      type: 'PURCHASE',
      partyId: 'om',
      lines: [{ itemId: 'chana', godownId: 'g1', quantity: '25', unitId: 'bori', rate: '2400' }],
    });
    expect(p.lines[0]).toMatchObject({ unitId: 'bori' });
    expect(p.lines[0]!.quantity.toString()).toBe('25');
    expect(p.lines[0]!.quantityBase.toString()).toBe('1000');
    expect(p.movements).toHaveLength(1);
    expect(p.movements[0]).toMatchObject({ type: 'PURCHASE_IN', godownId: 'g1' });
    expect(p.movements[0]!.quantityBase.toString()).toBe('1000');
    expect(p.totalAmount.toFixed(2)).toBe('60000.00');
  });

  it('puts the unpaid part of a purchase on the supplier ledger as payable', () => {
    const p = plan({
      type: 'PURCHASE',
      partyId: 'om',
      lines: [{ itemId: 'chana', godownId: 'g1', quantity: '25', unitId: 'bori', rate: '2400' }],
      payment: { amount: '20000', mode: 'BANK' },
    });
    expect(p.ledgerEntries.map((e) => [e.type, e.amount.toFixed(2)])).toEqual([
      ['PURCHASE', '-60000.00'],
      ['PAYMENT_OUT', '20000.00'],
    ]);
    expect(p.partyBalanceDelta.toFixed(2)).toBe('-40000.00'); // we owe ₹40,000 more
  });

  it('rejects a purchase from a customer-only party', () => {
    expect(() =>
      plan({
        type: 'PURCHASE',
        partyId: 'sharma',
        lines: [{ itemId: 'chana', godownId: 'g1', quantity: '1', unitId: 'bori', rate: '1' }],
        payment: { amount: '1', mode: 'CASH' },
      }),
    ).toThrow(/not set up as a supplier/);
  });
});

describe('sale', () => {
  const sale = {
    type: 'SALE',
    partyId: 'sharma',
    lines: [
      // chana priced per kg, quantity in bori: 10 × 40 × 62 = 24,800
      {
        itemId: 'chana',
        godownId: 'g1',
        quantity: '10',
        unitId: 'bori',
        rate: '62',
        rateUnitId: 'kg',
      },
      // cheeni priced per bori: 5 × 2,150 = 10,750
      { itemId: 'cheeni', godownId: 'g1', quantity: '5', unitId: 'bori', rate: '2150' },
    ],
    payment: { amount: '10000', mode: 'CASH' },
  } satisfies PostTransactionInput;

  it('reduces stock from the source godown in base units', () => {
    const p = plan(sale);
    expect(p.movements.map((m) => [m.type, m.itemId, m.quantityBase.toString()])).toEqual([
      ['SALE_OUT', 'chana', '-400'],
      ['SALE_OUT', 'cheeni', '-250'],
    ]);
  });

  it('prices lines correctly when the rate unit differs from the quantity unit', () => {
    const p = plan(sale);
    expect(p.lines.map((l) => l.amount.toFixed(2))).toEqual(['24800.00', '10750.00']);
    expect(p.totalAmount.toFixed(2)).toBe('35550.00');
  });

  it('records a partial payment and the rest as customer udhaar', () => {
    const p = plan(sale);
    expect(p.paidAmount.toFixed(2)).toBe('10000.00');
    expect(p.paymentMode).toBe('CASH');
    expect(p.ledgerEntries.map((e) => [e.type, e.amount.toFixed(2)])).toEqual([
      ['SALE', '35550.00'],
      ['PAYMENT_IN', '-10000.00'],
    ]);
    expect(p.partyBalanceDelta.toFixed(2)).toBe('25550.00');
  });

  it('allows a walk-in cash sale with no party only when fully paid', () => {
    const cash = plan({
      type: 'SALE',
      lines: [{ itemId: 'chana', godownId: 'g1', quantity: '1', unitId: 'bori', rate: '2500' }],
      payment: { amount: '2500', mode: 'UPI' },
    });
    expect(cash.partyId).toBeNull();
    expect(cash.ledgerEntries).toEqual([]);

    expect(() =>
      plan({
        type: 'SALE',
        lines: [{ itemId: 'chana', godownId: 'g1', quantity: '1', unitId: 'bori', rate: '2500' }],
        payment: { amount: '1000', mode: 'CASH' },
      }),
    ).toThrow(/party is required/);
  });

  it('rejects paying more than the bill', () => {
    expect(() => plan({ ...sale, payment: { amount: '40000', mode: 'CASH' } })).toThrow(
      /cannot exceed/,
    );
  });

  it('rounds each line to paise, then totals', () => {
    // 3 kg at ₹33.33/kg = 99.99; 0.333 kg at ₹10/kg = 3.33
    const p = plan({
      type: 'SALE',
      partyId: 'sharma',
      lines: [
        { itemId: 'chana', godownId: 'g1', quantity: '3', unitId: 'kg', rate: '33.33' },
        { itemId: 'chana', godownId: 'g2', quantity: '0.333', unitId: 'kg', rate: '10' },
      ],
    });
    expect(p.lines.map((l) => l.amount.toFixed(2))).toEqual(['99.99', '3.33']);
    expect(p.totalAmount.toFixed(2)).toBe('103.32');
  });

  it('rejects unknown, inactive or unconfigured references', () => {
    const line = { godownId: 'g1', quantity: '1', unitId: 'bori', rate: '1' };
    const base = { type: 'SALE' as const, partyId: 'sharma' };
    expect(() => plan({ ...base, lines: [{ ...line, itemId: 'nope' }] })).toThrow(/Unknown item/);
    expect(() => plan({ ...base, lines: [{ ...line, itemId: 'old' }] })).toThrow(/inactive/);
    expect(() => plan({ ...base, lines: [{ ...line, itemId: 'chana', godownId: 'g9' }] })).toThrow(
      /Unknown godown/,
    );
    expect(() => plan({ ...base, lines: [{ ...line, itemId: 'chana', unitId: 'tin' }] })).toThrow(
      /not configured/,
    );
    expect(() =>
      plan({ ...base, partyId: 'ghost', lines: [{ ...line, itemId: 'chana' }] }),
    ).toThrow(/Unknown party/);
  });
});

describe('payments and opening balances', () => {
  it('payment in reduces what the customer owes', () => {
    const p = plan({ type: 'PAYMENT_IN', partyId: 'sharma', amount: '5000', mode: 'UPI' });
    expect(p.partyBalanceDelta.toFixed(2)).toBe('-5000.00');
    expect(p.movements).toEqual([]);
  });

  it('payment out reduces what we owe the supplier', () => {
    const p = plan({ type: 'PAYMENT_OUT', partyId: 'om', amount: '15000', mode: 'BANK' });
    expect(p.partyBalanceDelta.toFixed(2)).toBe('15000.00');
  });

  it('opening balance sign follows its direction', () => {
    expect(
      plan({
        type: 'OPENING_BALANCE',
        partyId: 'sharma',
        amount: '1200',
        direction: 'RECEIVABLE',
      }).partyBalanceDelta.toFixed(2),
    ).toBe('1200.00');
    expect(
      plan({
        type: 'OPENING_BALANCE',
        partyId: 'om',
        amount: '900',
        direction: 'PAYABLE',
      }).partyBalanceDelta.toFixed(2),
    ).toBe('-900.00');
  });
});

describe('customer outstanding over a sequence of transactions', () => {
  it('matches the running ledger balance', () => {
    const steps = [
      plan({
        type: 'OPENING_BALANCE',
        partyId: 'sharma',
        amount: '12500',
        direction: 'RECEIVABLE',
      }),
      plan({
        type: 'SALE',
        partyId: 'sharma',
        lines: [{ itemId: 'chana', godownId: 'g1', quantity: '10', unitId: 'bori', rate: '2480' }],
        payment: { amount: '10000', mode: 'CASH' },
      }),
      plan({ type: 'PAYMENT_IN', partyId: 'sharma', amount: '7300.50', mode: 'UPI' }),
    ];
    const entries = steps.flatMap((s) => s.ledgerEntries);
    const balances = runningBalances(dec(0), entries);
    expect(balances.map((b) => b.toFixed(2))).toEqual([
      '12500.00',
      '37300.00',
      '27300.00',
      '19999.50',
    ]);
    expect(sum(steps.map((s) => s.partyBalanceDelta)).toFixed(2)).toBe('19999.50');
  });
});

describe('stock transfer', () => {
  it('moves stock out of one godown and into another with no net change', () => {
    const p = plan({
      type: 'STOCK_TRANSFER',
      lines: [
        { itemId: 'chana', fromGodownId: 'g1', toGodownId: 'g2', quantity: '20', unitId: 'bori' },
      ],
    });
    expect(p.movements.map((m) => [m.type, m.godownId, m.quantityBase.toString()])).toEqual([
      ['TRANSFER_OUT', 'g1', '-800'],
      ['TRANSFER_IN', 'g2', '800'],
    ]);
    expect(sum(p.movements.map((m) => m.quantityBase)).isZero()).toBe(true);
    expect(p.ledgerEntries).toEqual([]);
  });
});

describe('stock calculations', () => {
  it('aggregates multiple lines of the same item and godown', () => {
    const deltas = aggregateStockDeltas([
      { lineNo: 1, itemId: 'chana', godownId: 'g1', type: 'SALE_OUT', quantityBase: dec('-400') },
      { lineNo: 2, itemId: 'chana', godownId: 'g1', type: 'SALE_OUT', quantityBase: dec('-40') },
      { lineNo: 3, itemId: 'chana', godownId: 'g2', type: 'SALE_OUT', quantityBase: dec('-10') },
    ]);
    expect(deltas.map((d) => [d.godownId, d.delta.toString()])).toEqual([
      ['g1', '-440'],
      ['g2', '-10'],
    ]);
  });

  it('projects balances and reports shortfalls per godown', () => {
    const current = new Map([
      [stockKey('g1', 'chana'), dec('500')],
      [stockKey('g2', 'chana'), dec('5')],
    ]);
    const { after, shortfalls } = projectStock(current, [
      { godownId: 'g1', itemId: 'chana', delta: dec('-440') },
      { godownId: 'g2', itemId: 'chana', delta: dec('-10') },
      { godownId: 'g2', itemId: 'cheeni', delta: dec('250') },
    ]);
    expect(after.get(stockKey('g1', 'chana'))!.toString()).toBe('60');
    expect(after.get(stockKey('g2', 'cheeni'))!.toString()).toBe('250');
    expect(shortfalls).toHaveLength(1);
    expect(shortfalls[0]).toMatchObject({ godownId: 'g2', itemId: 'chana' });
    expect(shortfalls[0]!.available.toString()).toBe('5');
    expect(shortfalls[0]!.required.toString()).toBe('10');
  });

  it('line amount is exact for rates in a different unit', () => {
    const chana = catalog.items.get('chana')!;
    // 2.5 quintal at ₹2,480 per bori(40kg) = 250/40 × 2480 = 15,500
    expect(lineAmount(chana, dec('2.5'), 'quintal', dec('2480'), 'bori').toFixed(2)).toBe(
      '15500.00',
    );
  });
});
