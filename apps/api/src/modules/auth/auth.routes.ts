import { Router, type CookieOptions, type RequestHandler } from 'express';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseCookies } from '../../lib/http.js';
import { createSession, revokeSession, revokeUserSessions } from '../../lib/sessions.js';
import { signToken, verifyToken } from '../../lib/tokens.js';
import {
  actorOf,
  requireAuth,
  sessionCookieName,
  sessionIdOf,
  type AuthConfig,
  type SessionClaims,
} from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import {
  changeOwnPassword,
  currentSession,
  demoLogin,
  listDemoAccounts,
  passwordLogin,
} from './auth.service.js';

export function authRouter(db: Db, config: AuthConfig): Router {
  const router = Router();
  const cookieName = sessionCookieName(config);
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/api',
  };

  const demoOnly: RequestHandler = (_req, _res, next) => {
    next(config.demoLoginEnabled ? undefined : new AppError('NOT_FOUND', 'Demo login is disabled'));
  };

  router.get('/demo-accounts', demoOnly, async (_req, res) => {
    res.json({ data: await listDemoAccounts(db) });
  });

  const startSession = async (res: Parameters<RequestHandler>[1], actor: ActorContext) => {
    const sid = await createSession(db, actor, config.sessionTtlSeconds);
    const token = signToken<SessionClaims>(
      'session',
      { sub: actor.userId, bid: actor.businessId, sid },
      config.jwtSecret,
      config.sessionTtlSeconds,
    );
    res.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: config.sessionTtlSeconds * 1000,
    });
    res.json({ data: await currentSession(db, actor) });
  };
  const loginLimit = rateLimit({ windowMs: 60_000, max: config.loginRatePerMinute });

  /** Whether the demo accounts may be offered (the login page asks before showing them). */
  router.get('/config', (_req, res) => {
    res.json({ data: { demoLogin: config.demoLoginEnabled } });
  });

  router.post('/demo-login', demoOnly, loginLimit, async (req, res) => {
    await startSession(res, await demoLogin(db, req.body));
  });

  router.post('/login', loginLimit, async (req, res) => {
    await startSession(res, await passwordLogin(db, req.body));
  });

  router.post('/password', requireAuth(db, config), loginLimit, async (req, res) => {
    const actor = actorOf(res);
    await changeOwnPassword(db, actor, req.body);
    // Other devices must sign in again with the new password; this one stays signed in.
    await revokeUserSessions(db, actor.userId, sessionIdOf(res));
    res.status(204).end();
  });

  /** Ends this session on the server too, so a copied cookie no longer works. */
  router.post('/logout', async (req, res) => {
    const token = parseCookies(req.headers.cookie)[cookieName];
    const claims = token ? verifyToken<SessionClaims>('session', token, config.jwtSecret) : null;
    if (claims && typeof claims.sid === 'string') await revokeSession(db, claims.sid);
    res.clearCookie(cookieName, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth(db, config), async (_req, res) => {
    res.json({ data: await currentSession(db, actorOf(res)) });
  });

  return router;
}
