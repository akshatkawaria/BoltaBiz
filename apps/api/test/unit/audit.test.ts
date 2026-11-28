import { describe, expect, it } from 'vitest';
import {
  assertCountUnit,
  countStatus,
  evaluateCount,
  inAllUnits,
  missingReasons,
  sumVariance,
} from '../../src/domain/audit.js';
import { dec } from '../../src/domain/decimal.js';
import { buildItemUnitFactors } from '../../src/domain/units.js';
import { AppError } from '../../src/lib/errors.js';

const chana = buildItemUnitFactors({
  id: 'chana',
  name: 'Chana',
  baseUnitId: 'kg',
  units: [
    { unitId: 'kg', factor: '1' },
    { unitId: 'bori', factor: '40' },
    { unitId: 'qtl', factor: '100' },
  ],
});
const cheeni = buildItemUnitFactors({
  id: 'cheeni',
  name: 'Cheeni',
  baseUnitId: 'kg',
  units: [
    { unitId: 'kg', factor: '1' },
    { unitId: 'bori', factor: '50' },
    { unitId: 'qtl', factor: '100' },
  ],
});
const codes = new Map([
  ['kg', 'kg'],
  ['bori', 'bori'],
  ['qtl', 'quintal'],
]);

describe('evaluateCount', () => {
  it('detects a shortage in base units using the product conversion', () => {
    const r = evaluateCount(chana, '68', 'bori', '2800');
    expect(r.countedBase.toString()).toBe('2720');
    expect(r.varianceBase.toString()).toBe('-80');
    expect(r.status).toBe('SHORT');
  });

  it('detects excess and a match', () => {
    expect(evaluateCount(chana, '72', 'bori', '2800').status).toBe('EXCESS');
    expect(evaluateCount(chana, '28', 'qtl', '2800').status).toBe('MATCH');
  });

  it('the same bori count means different kg for different products', () => {
    expect(evaluateCount(chana, '2', 'bori', '0').varianceBase.toString()).toBe('80');
    expect(evaluateCount(cheeni, '2', 'bori', '0').varianceBase.toString()).toBe('100');
  });

  it('accepts a zero count (product missing from the godown)', () => {
    const r = evaluateCount(chana, '0', 'bori', '600');
    expect(r.varianceBase.toString()).toBe('-600');
    expect(r.status).toBe('SHORT');
  });

  it('rejects a unit not configured for the product', () => {
    expect(() => assertCountUnit(chana, 'katta')).toThrow(AppError);
    expect(() => evaluateCount(chana, '1', 'katta', '0')).toThrow(/not configured/);
  });
});

describe('inAllUnits', () => {
  it('shows a difference in kg, bori and quintal, smallest unit first', () => {
    expect(inAllUnits(chana, '-80', codes, new Set(['bori']))).toEqual([
      { unitId: 'kg', unit: 'kg', quantity: '-80.000', packages: null },
      {
        unitId: 'bori',
        unit: 'bori',
        quantity: '-2.000',
        packages: { whole: '-2', rest: '0', restUnit: 'kg' },
      },
      { unitId: 'qtl', unit: 'quintal', quantity: '-0.800', packages: null },
    ]);
  });

  it('handles part bags exactly, and gives bags whole (1 bori + 20 kg, not 1.5 bori)', () => {
    expect(inAllUnits(chana, '60', codes, new Set(['bori']))[1]).toMatchObject({
      unit: 'bori',
      quantity: '1.500',
      packages: { whole: '1', rest: '20', restUnit: 'kg' },
    });
  });
});

describe('approval checks', () => {
  const lines = [
    { itemId: 'chana', varianceBase: '-80' },
    { itemId: 'cheeni', varianceBase: '0' },
    { itemId: 'gehun', varianceBase: '100' },
  ];

  it('requires a reason only for products with a difference', () => {
    expect(missingReasons(lines, new Map())).toEqual(['chana', 'gehun']);
    expect(
      missingReasons(
        lines,
        new Map([
          ['chana', 'chuhe ne khaya'],
          ['gehun', '  '],
        ]),
      ),
    ).toEqual(['gehun']);
    expect(
      missingReasons(
        lines,
        new Map([
          ['chana', 'seelan'],
          ['gehun', 'galat entry'],
        ]),
      ),
    ).toEqual([]);
  });

  it('sums net variance and classifies status', () => {
    expect(sumVariance(lines).toString()).toBe('20');
    expect(countStatus(dec('0'))).toBe('MATCH');
    expect(countStatus(dec('-0.001'))).toBe('SHORT');
  });
});
