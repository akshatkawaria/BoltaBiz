import { Router, type CookieOptions, type RequestHandler } from 'express';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { signToken } from '../../lib/tokens.js';
import {
  actorOf,
  requireAuth,
  SESSION_COOKIE,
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
    const token = signToken<SessionClaims>(
      'session',
      { sub: actor.userId, bid: actor.businessId },
      config.jwtSecret,
      config.sessionTtlSeconds,
    );
    res.cookie(SESSION_COOKIE, token, {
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
    await changeOwnPassword(db, actorOf(res), req.body);
    res.status(204).end();
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth(db, config), async (_req, res) => {
    res.json({ data: await currentSession(db, actorOf(res)) });
  });

  return router;
}
