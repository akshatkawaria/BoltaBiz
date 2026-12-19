import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';
import compression from 'compression';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { AppError } from './lib/errors.js';
import { isDatabaseUp, type Db } from './lib/prisma.js';
import { tenantGuard } from './middleware/tenant.js';
import { requireAuth, type AuthConfig } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { auditsRouter } from './modules/audits/audits.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { catalogRouter } from './modules/catalog/catalog.routes.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';
import type { AppEnv } from './config/appEnv.js';
import { healthRouter } from './modules/health/health.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { ledgerRouter } from './modules/ledger/ledger.routes.js';
import type { TransactionExtractor } from './modules/voice/extractor.js';
import { plansRouter } from './modules/plans/plans.routes.js';
import { teamRouter } from './modules/team/team.routes.js';
import { assistantRouter, type AssistantDeps } from './modules/assistant/assistant.routes.js';
import { voiceRouter } from './modules/voice/voice.routes.js';
import { udhaarRouter } from './modules/udhaar/udhaar.routes.js';
import {
  transactionsRouter,
  transactionWorkflowRouter,
} from './modules/transactions/transactions.routes.js';

export type AppDeps = {
  logger: Logger;
  db: Db;
  auth: AuthConfig;
  /** Gemini (or a test double). Null when GEMINI_API_KEY is not configured. */
  extractor?: TransactionExtractor | null;
  /** AI interpret calls allowed per user per minute. */
  voicePerMinute?: number;
  /** Serve the built web app from this folder (single-process demo / deployment). */
  webDistDir?: string;
  /** Reverse proxies to trust for the client IP (rate limits). 0 = none. */
  trustProxy?: number;
  /** Shown by /health so setup can be checked without exposing the key. */
  aiModel?: string | null;
  /** The live conversational assistant (Gemini Live); off when absent. */
  assistant?: Omit<AssistantDeps, 'secret'>;
  /** Overridable for tests; defaults to a `SELECT 1` against `db`. */
  checkDatabase?: () => Promise<boolean>;
  /** Deployment kind; production hides diagnostics. Defaults to development. */
  appEnv?: AppEnv;
};

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Write requests must carry JSON. Together with SameSite=Lax session cookies this blocks
 * cross-site HTML form posts (which cannot send application/json).
 */
const requireJsonBody: RequestHandler = (req, _res, next) => {
  const hasBody =
    Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'];
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
    hasBody &&
    !req.is('application/json')
  ) {
    next(new AppError('VALIDATION_ERROR', 'Request body must be JSON', undefined, 415));
    return;
  }
  next();
};

/** Builds the Express app. Dependencies are injected so tests control the database. */
export function createApp({
  logger,
  db,
  auth,
  checkDatabase,
  extractor = null,
  voicePerMinute = 20,
  webDistDir,
  trustProxy = 0,
  aiModel = null,
  assistant,
  appEnv = 'development',
}: AppDeps): Express {
  const app = express();
  if (trustProxy > 0) app.set('trust proxy', trustProxy);

  app.disable('x-powered-by');
  // gzip JSON and the web bundle (about 4× smaller over mobile networks).
  app.use(compression());
  app.use(
    helmet({
      // The demo runs over plain http://localhost; HTTPS is added by the hosting platform.
      contentSecurityPolicy: {
        directives: {
          upgradeInsecureRequests: null,
          // The live assistant streams audio straight to Gemini Live (a short-lived token, no key).
          connectSrc: [
            "'self'",
            'wss://generativelanguage.googleapis.com',
            'https://generativelanguage.googleapis.com',
          ],
          // Microphone audio is processed by an AudioWorklet served from this origin.
          workerSrc: ["'self'"],
        },
      },
    }),
  );
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
    }),
  );
  app.use(requireJsonBody);
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  api.use(
    '/health',
    healthRouter(
      checkDatabase ?? (() => isDatabaseUp(db)),
      { configured: extractor !== null, model: extractor ? aiModel : null },
      appEnv !== 'production',
    ),
  );
  api.use('/auth', authRouter(db, auth));

  // Deny by default: everything below needs a valid server-side session, and acts only on the
  // session's business. A route added below is protected without being listed anywhere.
  api.use(requireAuth(db, auth), tenantGuard);
  api.use(catalogRouter(db));
  api.use(ledgerRouter(db));
  api.use('/transactions', transactionsRouter(db, auth.jwtSecret));
  api.use('/sales', transactionWorkflowRouter(db, auth.jwtSecret, ['SALE']));
  api.use('/purchases', transactionWorkflowRouter(db, auth.jwtSecret, ['PURCHASE']));
  api.use(
    '/payments',
    transactionWorkflowRouter(db, auth.jwtSecret, ['PAYMENT_IN', 'PAYMENT_OUT']),
  );
  api.use('/transfers', transactionWorkflowRouter(db, auth.jwtSecret, ['STOCK_TRANSFER']));
  api.use('/plans', plansRouter(db, auth.jwtSecret));
  api.use('/team', teamRouter(db));
  api.use('/inventory', inventoryRouter(db));
  api.use('/dashboard', dashboardRouter(db));
  api.use('/audits', auditsRouter(db));
  api.use('/udhaar', udhaarRouter(db));
  api.use('/voice', voiceRouter(db, { extractor, secret: auth.jwtSecret }, voicePerMinute));
  api.use(
    '/assistant',
    assistantRouter(db, {
      minter: assistant?.minter ?? null,
      model: assistant?.model ?? null,
      voice: assistant?.voice ?? null,
      sessionsPerMinute: assistant?.sessionsPerMinute ?? 6,
      chatModel: assistant?.chatModel ?? null,
      ...(assistant?.store && { store: assistant.store }),
      chatPerMinute: assistant?.chatPerMinute ?? voicePerMinute,
      secret: auth.jwtSecret,
    }),
  );

  app.use('/api/v1', api);

  if (webDistDir && existsSync(join(webDistDir, 'index.html'))) {
    // Same origin for app and API: no CORS, and the session cookie just works.
    // Vite fingerprints everything in /assets: cache it for a year. index.html must always be
    // revalidated so a new deploy is picked up immediately.
    app.use(
      '/assets',
      express.static(join(webDistDir, 'assets'), { immutable: true, maxAge: '365d', index: false }),
    );
    app.use(express.static(webDistDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(webDistDir, 'index.html'));
    });
  }
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
