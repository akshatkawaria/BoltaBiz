import { describe, expect, it } from 'vitest';
import { en, hi, isLanguage } from './messages';

describe('i18n messages', () => {
  it('English defines exactly the Hindi keys', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(hi).sort());
  });

  it('has no empty translations', () => {
    for (const dict of [hi, en]) {
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim(), key).not.toBe('');
      }
    }
  });

  it('recognises only supported languages', () => {
    expect(isLanguage('hi')).toBe(true);
    expect(isLanguage('en')).toBe(true);
    expect(isLanguage('fr')).toBe(false);
    expect(isLanguage(null)).toBe(false);
  });
});
