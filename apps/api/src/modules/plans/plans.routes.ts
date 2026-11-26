import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { actorOf } from '../../middleware/auth.js';
import { getTransaction } from '../transactions/transactions.queries.js';
import { readIdempotencyKey } from '../transactions/transactions.workflow.js';
import { confirmPlan, postedPlanProfit, previewPlan } from './plans.service.js';
import { profitToday } from './profit.service.js';

/**
 * Multi-operation plans (one dictated command → several transactions).
 *   POST /plans/preview  → full preview with a signed token; writes nothing
 *   POST /plans          → { previewToken, plan } + Idempotency-Key; posts everything atomically
 *   GET  /plans/profit/today → today's gross profit from posted sales
 */
export function plansRouter(db: Db, secret: string): Router {
  const router = Router();

  router.post('/preview', async (req, res) => {
    res.json({ data: await previewPlan(db, actorOf(res), req.body, secret) });
  });

  router.post('/', async (req, res) => {
    const actor = actorOf(res);
    const key = readIdempotencyKey(req.headers['idempotency-key']);
    const { ids, replayed } = await confirmPlan(db, actor, req.body, key, secret);
    const transactions = [];
    for (const id of ids) transactions.push(await getTransaction(db, actor.businessId, id));
    res
      .status(replayed ? 200 : 201)
      .setHeader('Idempotent-Replayed', String(replayed))
      .json({
        data: { replayed, transactions, profit: await postedPlanProfit(db, actor.businessId, ids) },
      });
  });

  router.get('/profit/today', async (_req, res) => {
    res.json({ data: await profitToday(db, actorOf(res).businessId) });
  });

  return router;
}
