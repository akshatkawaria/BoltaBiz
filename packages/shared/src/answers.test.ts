import { describe, expect, it } from 'vitest';
import { parsePackageSizeAnswer, parseSaleGodownAnswer, spokenNumber } from './answers.js';

describe('package weight answers', () => {
  it.each([
    ['50 kilo', '50'],
    ['50 kg', '50'],
    ['Pachaas kilo ki', '50'],
    ['पचास किलो', '50'],
    ['३० किलो वाली', '30'],
    ['37.5', '37.5'],
    ['tees kilo wali', '30'],
  ])('%s → %s', (said, kg) => expect(parsePackageSizeAnswer(said)).toBe(kg));

  it('reads "doosri wali" against the sizes offered', () => {
    expect(parsePackageSizeAnswer('doosri wali', ['30', '50'])).toBe('50');
    expect(parsePackageSizeAnswer('पहली वाली', ['30', '50'])).toBe('30');
    expect(parsePackageSizeAnswer('doosri wali')).toBeNull();
    expect(parsePackageSizeAnswer('pata nahi')).toBeNull();
  });

  it('finds spoken numbers', () => {
    expect(spokenNumber('is baar chalis kilo')).toBe('40');
    expect(spokenNumber('nothing')).toBeNull();
  });
});

describe('one answer for several sales', () => {
  const godowns = [
    { id: 'g1', code: 'G1', name: 'Mandi Road Godown' },
    { id: 'g2', code: 'G2', name: 'Station Road Godown' },
  ];
  const sales = [
    { key: 'a', party: 'Advik' },
    { key: 'b', party: 'Akshat' },
  ];
  const parse = (said: string) => parseSaleGodownAnswer(said, godowns, sales);

  it.each([
    ['Dono Godown 1 se.', { a: 'g1', b: 'g1' }],
    ['Dono Godown 2 se.', { a: 'g2', b: 'g2' }],
    ['both from G2', { a: 'g2', b: 'g2' }],
    ['दोनों गोदाम 1 से', { a: 'g1', b: 'g1' }],
    ['ek hi godown, pehle wale godown se', { a: 'g1', b: 'g1' }],
    ['Godown 1', { a: 'g1', b: 'g1' }],
    ['Advik ki Godown 1 se aur Akshat ki Godown 2 se.', { a: 'g1', b: 'g2' }],
    ['Akshat ki G2 se, Advik ki G1 se', { a: 'g1', b: 'g2' }],
    ['Advik ki Mandi Road Godown se aur Akshat ki Station Road Godown se', { a: 'g1', b: 'g2' }],
  ])('%s', (said, expected) => expect(parse(said)).toEqual(expected));

  it('does not guess when the answer leaves a sale open', () => {
    expect(parse('Advik ki Godown 1 se')).toBeNull();
    expect(parse('alag alag')).toBeNull();
    expect(parse('Godown 1 aur Godown 2')).toBeNull();
    expect(parse('Godown 9 se')).toBeNull();
  });
});
