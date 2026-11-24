import { describe, expect, it } from 'vitest';
import {
  buildItemUnitFactors,
  convertQuantity,
  factorFor,
  fromBaseQuantity,
  toBaseQuantity,
} from '../../src/domain/units.js';
import { AppError } from '../../src/lib/errors.js';

// Same unit names, different sizes per product.
const chana = buildItemUnitFactors({
  id: 'chana',
  name: 'Chana',
  baseUnitId: 'kg',
  units: [
    { unitId: 'kg', factor: '1' },
    { unitId: 'bori', factor: '40' },
    { unitId: 'quintal', factor: '100' },
  ],
});
const cheeni = buildItemUnitFactors({
  id: 'cheeni',
  name: 'Cheeni',
  baseUnitId: 'kg',
  units: [
    { unitId: 'kg', factor: '1' },
    { unitId: 'bori', factor: '50' },
    { unitId: 'quintal', factor: '100' },
  ],
});

describe('product-specific unit conversion', () => {
  it('converts the same unit differently for different products', () => {
    expect(toBaseQuantity(chana, '10', 'bori').toString()).toBe('400');
    expect(toBaseQuantity(cheeni, '10', 'bori').toString()).toBe('500');
  });

  it('converts quintal and kg', () => {
    expect(toBaseQuantity(chana, '2.5', 'quintal').toString()).toBe('250');
    expect(toBaseQuantity(chana, '37.5', 'kg').toString()).toBe('37.5');
  });

  it('converts back from base for display', () => {
    expect(fromBaseQuantity(chana, '1000', 'bori').toString()).toBe('25');
    expect(fromBaseQuantity(cheeni, '1000', 'bori').toString()).toBe('20');
    expect(fromBaseQuantity(chana, '30', 'bori').toString()).toBe('0.75');
  });

  it('converts between two non-base units of the same item', () => {
    // 5 quintal chana = 500 kg = 12.5 bori of 40 kg
    expect(convertQuantity(chana, '5', 'quintal', 'bori').toString()).toBe('12.5');
    // 5 quintal cheeni = 10 bori of 50 kg
    expect(convertQuantity(cheeni, '5', 'quintal', 'bori').toString()).toBe('10');
  });

  it('handles fractional bags exactly (no floating point drift)', () => {
    // 0.1 + 0.2 style traps: 3 × 0.1 bori × 40 = 12 kg exactly
    const total = ['0.1', '0.1', '0.1']
      .map((q) => toBaseQuantity(chana, q, 'bori'))
      .reduce((a, b) => a.plus(b));
    expect(total.toString()).toBe('12');
  });

  it('rounds base quantities to 3 decimals, half up', () => {
    const odd = buildItemUnitFactors({
      id: 'x',
      name: 'Odd',
      baseUnitId: 'kg',
      units: [{ unitId: 'tin', factor: '15.4321' }],
    });
    expect(toBaseQuantity(odd, '1', 'tin').toFixed(3)).toBe('15.432');
    expect(toBaseQuantity(odd, '0.5', 'tin').toFixed(3)).toBe('7.716'); // 7.71605 → 7.716
  });

  it('rejects a unit not configured for the product', () => {
    const noQuintal = buildItemUnitFactors({
      id: 'p',
      name: 'Packet Item',
      baseUnitId: 'kg',
      units: [{ unitId: 'kg', factor: '1' }],
    });
    expect(() => factorFor(noQuintal, 'bori')).toThrow(AppError);
    expect(() => toBaseQuantity(noQuintal, '1', 'bori')).toThrow(/not configured/);
  });
});
