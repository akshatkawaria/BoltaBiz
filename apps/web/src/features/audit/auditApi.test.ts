import { describe, expect, it } from 'vitest';
import { formatAllUnits, primaryUnit } from './auditApi';

const shortage = {
  base: '-80.000',
  inUnits: [
    { unitId: 'kg', unit: 'kg', quantity: '-80.000' },
    { unitId: 'b', unit: 'bori', quantity: '-2.000' },
    { unitId: 'q', unit: 'quintal', quantity: '-0.800' },
  ],
};

describe('audit quantity formatting', () => {
  it('shows a difference in bori, kg and quintal', () => {
    expect(formatAllUnits(shortage)).toBe('−80 kg · −2 bori · −0.8 quintal');
  });

  it('marks excess with a plus sign when asked', () => {
    const excess = {
      base: '100.000',
      inUnits: [{ unitId: 'kg', unit: 'kg', quantity: '100.000' }],
    };
    expect(formatAllUnits(excess, { signed: true })).toBe('+100 kg');
    expect(
      formatAllUnits(
        { base: '0', inUnits: [{ unitId: 'kg', unit: 'kg', quantity: '0.000' }] },
        { signed: true },
      ),
    ).toBe('0 kg');
  });

  it('prefers the bag unit for the headline quantity', () => {
    expect(primaryUnit(shortage, 'kg')).toBe('−2 bori');
    expect(
      primaryUnit({ base: '5', inUnits: [{ unitId: 'kg', unit: 'kg', quantity: '5.000' }] }, 'kg'),
    ).toBe('5 kg');
  });
});
