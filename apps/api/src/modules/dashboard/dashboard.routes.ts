import { dashboardQuerySchema } from '@boltabiz/shared';
import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { dashboardSummary } from './dashboard.service.js';

export function dashboardRouter(db: Db): Router {
  const router = Router();
  router.get('/summary', async (req, res) => {
    const { date } = parseInput(dashboardQuerySchema, req.query);
    res.json({ data: await dashboardSummary(db, actorOf(res).businessId, date) });
  });
  return router;
}
