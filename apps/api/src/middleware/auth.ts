import type { RequestHandler, Response } from 'express';
import type { Role } from '../generated/prisma/client.js';
import type { ActorContext } from '../lib/context.js';
import { AppError } from '../lib/errors.js';
import { parseCookies } from '../lib/http.js';
import type { Db } from '../lib/prisma.js';
import { verifyToken } from '../lib/tokens.js';

export const SESSION_COOKIE = 'bb_session';

export type SessionClaims = { sub: string; bid: string };

export type AuthConfig = {
  jwtSecret: string;
  demoLoginEnabled: boolean;
  /** Mark cookies Secure (HTTPS only). On in production. */
  secureCookies: boolean;
  sessionTtlSeconds: number;
  /** Demo-login attempts allowed per IP per minute. */
  loginRatePerMinute: number;
};

/** The verified actor for this request. Only set by `requireAuth`. */
export function actorOf(res: Response): ActorContext {
  const actor = res.locals.actor as ActorContext | undefined;
  if (!actor) throw new AppError('UNAUTHENTICATED', 'Please log in');
  return actor;
}

/**
 * Verifies the session cookie and re-checks the membership in the database on every request,
 * so removing a user from a business takes effect immediately. The business context comes
 * only from the signed session, never from the request body, query or AI output.
 */
export function requireAuth(db: Db, config: AuthConfig): RequestHandler {
  return async (req, res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const claims = token ? verifyToken<SessionClaims>('session', token, config.jwtSecret) : null;
    if (!claims || typeof claims.sub !== 'string' || typeof claims.bid !== 'string') {
      next(new AppError('UNAUTHENTICATED', 'Please log in'));
      return;
    }
    const membership = await db.membership.findUnique({
      where: { userId_businessId: { userId: claims.sub, businessId: claims.bid } },
      select: { role: true },
    });
    if (!membership) {
      next(new AppError('UNAUTHENTICATED', 'Your session is no longer valid, please log in again'));
      return;
    }
    const actor: ActorContext = {
      userId: claims.sub,
      businessId: claims.bid,
      role: membership.role,
    };
    res.locals.actor = actor;
    next();
  };
}

export function requireRole(role: Role): RequestHandler {
  return (_req, res, next) => {
    if (actorOf(res).role !== role) {
      next(new AppError('FORBIDDEN', 'Only the owner can do this'));
      return;
    }
    next();
  };
}
