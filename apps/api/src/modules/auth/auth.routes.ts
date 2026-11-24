import { Router, type CookieOptions, type RequestHandler } from 'express';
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
import { currentSession, demoLogin, listDemoAccounts } from './auth.service.js';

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

  router.post(
    '/demo-login',
    demoOnly,
    rateLimit({ windowMs: 60_000, max: config.loginRatePerMinute }),
    async (req, res) => {
      const actor = await demoLogin(db, req.body);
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
    },
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth(db, config), async (_req, res) => {
    res.json({ data: await currentSession(db, actorOf(res)) });
  });

  return router;
}
