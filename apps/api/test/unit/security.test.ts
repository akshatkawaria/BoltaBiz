import { postTransactionInputSchema } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../src/lib/errors.js';
import {
  decodeCursor,
  encodeCursor,
  istDayRange,
  parseCookies,
  toPage,
} from '../../src/lib/http.js';
import { signToken, verifyToken } from '../../src/lib/tokens.js';
import { inputFingerprint } from '../../src/modules/transactions/transactions.workflow.js';

const SECRET = 's'.repeat(32);

describe('signed tokens', () => {
  const now = Date.UTC(2026, 10, 27, 10, 0, 0);

  it('round-trips claims', () => {
    const token = signToken('session', { sub: 'u1', bid: 'b1' }, SECRET, 60, now);
    expect(verifyToken('session', token, SECRET, now)).toMatchObject({
      sub: 'u1',
      bid: 'b1',
      typ: 'session',
    });
  });

  it('rejects a tampered payload', () => {
    const token = signToken('session', { sub: 'u1', bid: 'b1' }, SECRET, 60, now);
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sub: 'u1', bid: 'OTHER', typ: 'session', iat: 0, exp: 9e9 }),
    ).toString('base64url');
    expect(verifyToken('session', `${h}.${forged}.${s}`, SECRET, now)).toBeNull();
  });

  it('rejects a wrong secret, expiry, wrong type and garbage', () => {
    const token = signToken('session', { sub: 'u1' }, SECRET, 60, now);
    expect(verifyToken('session', token, 'x'.repeat(32), now)).toBeNull();
    expect(verifyToken('session', token, SECRET, now + 61_000)).toBeNull();
    expect(verifyToken('preview', token, SECRET, now)).toBeNull();
    expect(verifyToken('session', 'not.a.token', SECRET, now)).toBeNull();
    expect(verifyToken('session', '', SECRET, now)).toBeNull();
  });
});

describe('http helpers', () => {
  it('parses cookies and ignores malformed pairs', () => {
    expect(parseCookies('a=1; bb_session=abc.def; bad; c=%E0%A4')).toEqual({
      a: '1',
      bb_session: 'abc.def',
    });
    expect(parseCookies(undefined)).toEqual({});
  });

  it('round-trips cursors and rejects invalid ones', () => {
    const schema = z.object({ v: z.number() });
    expect(decodeCursor(schema, encodeCursor({ v: 7 }))).toEqual({ v: 7 });
    expect(() => decodeCursor(schema, 'garbage')).toThrow(AppError);
    expect(() => decodeCursor(schema, encodeCursor({ v: 'x' }))).toThrow(AppError);
  });

  it('builds pages from limit + 1 rows', () => {
    expect(toPage([1, 2, 3], 2, (n) => ({ v: n }))).toEqual({
      data: [1, 2],
      nextCursor: encodeCursor({ v: 2 }),
    });
    expect(toPage([1, 2], 2, (n) => ({ v: n }))).toEqual({ data: [1, 2], nextCursor: null });
  });

  it('uses India time for business days', () => {
    // 20:00 UTC on 26 Nov is 01:30 IST on 27 Nov.
    const { day, start, end } = istDayRange(undefined, Date.UTC(2026, 10, 26, 20, 0));
    expect(day).toBe('2026-11-27');
    expect(start.toISOString()).toBe('2026-11-26T18:30:00.000Z');
    expect(end.toISOString()).toBe('2026-11-27T18:30:00.000Z');
    expect(() => istDayRange('2026-13-45')).toThrow(AppError);
  });
});

describe('preview fingerprint', () => {
  const base = {
    type: 'SALE',
    partyId: 'p1',
    lines: [{ itemId: 'i1', godownId: 'g1', quantity: 10, unitId: 'bori', rate: '2100' }],
  };
  const fp = (input: unknown) => inputFingerprint(postTransactionInputSchema.parse(input));

  it('is stable across equivalent inputs and ignores the idempotency key', () => {
    expect(fp(base)).toBe(fp({ ...base, lines: [{ ...base.lines[0], quantity: '10' }] }));
    expect(fp(base)).toBe(fp({ ...base, idempotencyKey: 'abcdefgh-1' }));
  });

  it('changes when anything that would be posted changes', () => {
    expect(fp(base)).not.toBe(fp({ ...base, lines: [{ ...base.lines[0], quantity: '11' }] }));
    expect(fp(base)).not.toBe(fp({ ...base, partyId: 'p2' }));
    expect(fp(base)).not.toBe(fp({ ...base, payment: { amount: '100', mode: 'CASH' } }));
  });
});
