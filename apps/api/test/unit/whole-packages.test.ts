import { describe, expect, it } from 'vitest';
import { wholePackages } from '../../src/domain/units.js';

describe('bags are shown whole, with the rest in kg', () => {
  it.each([
    ['690', '40', '17', '10'], // 17.25 bori of 40 kg
    ['700', '50', '14', '0'],
    ['10', '50', '0', '10'],
    ['0', '50', '0', '0'],
    ['-10', '50', '0', '-10'],
    ['2800', '40', '70', '0'],
    ['75', '30', '2', '15'], // "dhai bori" of 30 kg
    ['-690', '40', '-17', '-10'], // a shortfall splits the same way
    ['100.5', '37.5', '2', '25.5'],
    ['999.999', '50', '19', '49.999'],
  ])('%s kg in %s kg bags → %s + %s kg', (base, size, whole, rest) => {
    expect(wholePackages(base, size)).toEqual({ whole, rest });
  });

  it('loses nothing: whole × size + rest = the stock', () => {
    for (const [base, size] of [
      ['690', '40'],
      ['123.456', '25'],
      ['-77.7', '30'],
    ] as const) {
      const { whole, rest } = wholePackages(base, size);
      expect(Number(whole) * Number(size) + Number(rest)).toBeCloseTo(Number(base), 6);
    }
  });
});
