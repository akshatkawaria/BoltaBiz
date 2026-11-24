import { describe, expect, it } from 'vitest';
import { interpolate } from '../lib/i18n/messages';
import { parseRoute } from './routes';

describe('parseRoute', () => {
  it('reads the route from the hash', () => {
    expect(parseRoute('#/voice')).toBe('voice');
    expect(parseRoute('#/history?type=SALE')).toBe('history');
    expect(parseRoute('#udhaar')).toBe('udhaar');
  });

  it('falls back to the dashboard', () => {
    expect(parseRoute('')).toBe('dashboard');
    expect(parseRoute('#/admin')).toBe('dashboard');
  });
});

describe('interpolate', () => {
  it('fills placeholders and leaves unknown ones', () => {
    expect(interpolate('वाउचर नं. {no}', { no: 12 })).toBe('वाउचर नं. 12');
    expect(interpolate('{a} {b}', { a: 'x' })).toBe('x {b}');
  });
});
