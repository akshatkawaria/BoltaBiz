import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal HS256 JSON Web Tokens using Node's crypto (no extra dependency).
 * `typ` separates token purposes, so a preview token can never be used as a session.
 */

export type TokenType = 'session' | 'preview';

type Claims = { typ: TokenType; iat: number; exp: number };

const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signToken<T extends Record<string, unknown>>(
  type: TokenType,
  payload: T,
  secret: string,
  ttlSeconds: number,
  now: number = Date.now(),
): string {
  const iat = Math.floor(now / 1000);
  const body = base64url(JSON.stringify({ ...payload, typ: type, iat, exp: iat + ttlSeconds }));
  const signature = base64url(sign(`${HEADER}.${body}`, secret));
  return `${HEADER}.${body}.${signature}`;
}

/** Returns the payload if the token is authentic, unexpired and of the expected type; else null. */
export function verifyToken<T extends Record<string, unknown>>(
  type: TokenType,
  token: string,
  secret: string,
  now: number = Date.now(),
): (T & Claims) | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;

  const expected = sign(`${header}.${body}`, secret);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof claims !== 'object' || claims === null) return null;
  const c = claims as Partial<Claims>;
  if (c.typ !== type || typeof c.exp !== 'number') return null;
  if (Math.floor(now / 1000) >= c.exp) return null;
  return claims as T & Claims;
}
