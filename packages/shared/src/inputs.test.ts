import { describe, expect, it } from 'vitest';
import { createItemSchema } from './catalog.js';
import { amountSchema, quantitySchema } from './inputs.js';
import { postTransactionInputSchema } from './transactions.js';

describe('decimal input schemas', () => {
  it('normalizes numbers and strings to decimal strings', () => {
    expect(quantitySchema.parse(10)).toBe('10');
    expect(quantitySchema.parse(' 2.5 ')).toBe('2.5');
    expect(amountSchema.parse('2100.50')).toBe('2100.50');
  });

  it('rejects zero, negatives, too many decimals and exponent notation', () => {
    for (const bad of ['0', '0.000', '-1', '1.2345', '1e3', 'abc', '', 1e-7]) {
      expect(quantitySchema.safeParse(bad).success, String(bad)).toBe(false);
    }
    expect(amountSchema.safeParse('10.555').success).toBe(false);
  });
});

describe('createItemSchema', () => {
  it('rejects duplicate units and a base unit with factor other than 1', () => {
    const dup = createItemSchema.safeParse({
      name: 'Chana',
      baseUnitId: 'kg',
      units: [
        { unitId: 'bori', factor: '40' },
        { unitId: 'bori', factor: '50' },
      ],
    });
    expect(dup.success).toBe(false);

    const badBase = createItemSchema.safeParse({
      name: 'Chana',
      baseUnitId: 'kg',
      units: [{ unitId: 'kg', factor: '2' }],
    });
    expect(badBase.success).toBe(false);
  });
});

describe('postTransactionInputSchema', () => {
  it('accepts a sale with partial payment', () => {
    const parsed = postTransactionInputSchema.parse({
      type: 'SALE',
      partyId: 'p1',
      lines: [{ itemId: 'i1', godownId: 'g1', quantity: 10, unitId: 'bori', rate: 2100 }],
      payment: { amount: 5000, mode: 'CASH' },
    });
    expect(parsed.type).toBe('SALE');
  });

  it('rejects a transfer to the same godown', () => {
    const parsed = postTransactionInputSchema.safeParse({
      type: 'STOCK_TRANSFER',
      lines: [{ itemId: 'i1', fromGodownId: 'g1', toGodownId: 'g1', quantity: 1, unitId: 'kg' }],
    });
    expect(parsed.success).toBe(false);
  });

  it('requires a reason for a negative stock override', () => {
    const parsed = postTransactionInputSchema.safeParse({
      type: 'SALE',
      lines: [{ itemId: 'i1', godownId: 'g1', quantity: 1, unitId: 'kg', rate: 1 }],
      negativeStockOverride: { reason: '' },
    });
    expect(parsed.success).toBe(false);
  });
});
