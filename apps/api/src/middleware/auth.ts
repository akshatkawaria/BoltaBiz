import type { RequestHandler, Response } from 'express';
import type { Role } from '../generated/prisma/client.js';
import type { ActorContext } from '../lib/context.js';
import { AppError } from '../lib/errors.js';
import { parseCookies } from '../lib/http.js';
import type { Db } from '../lib/prisma.js';
import { verifyToken } from '../lib/tokens.js';

export const SESSION_COOKIE = 'bb_session';

/**
 * The session cookie's name. Over HTTPS it carries the `__Secure-` prefix, which browsers only
 * accept with the Secure flag, so the cookie can never be set or overwritten over plain HTTP.
 */
export const sessionCookieName = (config: Pick<AuthConfig, 'secureCookies'>) =>
  config.secureCookies ? `__Secure-${SESSION_COOKIE}` : SESSION_COOKIE;

/** sub = user, bid = business, sid = server-side session row. */
export type SessionClaims = { sub: string; bid: string; sid: string };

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
/** The current server-side session id (set by requireAuth). */
export function sessionIdOf(res: Response): string | undefined {
  return typeof res.locals.sessionId === 'string' ? res.locals.sessionId : undefined;
}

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
    const token = parseCookies(req.headers.cookie)[sessionCookieName(config)];
    const claims = token ? verifyToken<SessionClaims>('session', token, config.jwtSecret) : null;
    if (
      !claims ||
      typeof claims.sub !== 'string' ||
      typeof claims.bid !== 'string' ||
      typeof claims.sid !== 'string'
    ) {
      next(new AppError('UNAUTHENTICATED', 'Please log in'));
      return;
    }
    // One query: the session must exist, belong to this user and business, be unexpired and
    // not revoked, and the user must still be a member of the business.
    const session = await db.session.findFirst({
      where: {
        id: claims.sid,
        userId: claims.sub,
        businessId: claims.bid,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        user: {
          select: { memberships: { where: { businessId: claims.bid }, select: { role: true } } },
        },
      },
    });
    const membership = session?.user.memberships[0];
    if (!membership) {
      next(new AppError('UNAUTHENTICATED', 'Your session is no longer valid, please log in again'));
      return;
    }
    const actor: ActorContext = {
      userId: claims.sub,
      businessId: claims.bid,
      role: membership.role,
    };
    res.locals.sessionId = claims.sid;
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
