import type { Health } from '@boltabiz/shared';
import { Router } from 'express';

export function healthRouter(
  checkDatabase: () => Promise<boolean>,
  ai: { configured: boolean; model: string | null } = { configured: false, model: null },
  /** Production shows only up/down: no configuration details to anonymous callers. */
  exposeDiagnostics = true,
): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const databaseUp = await checkDatabase();
    const data: Health = {
      status: databaseUp ? 'ok' : 'degraded',
      database: databaseUp ? 'up' : 'down',
      uptimeSeconds: Math.round(process.uptime()),
      ...(exposeDiagnostics && { ai }),
      timestamp: new Date().toISOString(),
    };
    res.status(databaseUp ? 200 : 503).json({ data });
  });

  return router;
}
