import { idSchema, transactionListQuerySchema, TRANSACTION_TYPES } from '@boltabiz/shared';
import { Router } from 'express';
import type { TransactionType } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf, requireRole } from '../../middleware/auth.js';
import { voidTransaction } from '../posting/posting.service.js';
import { getTransaction, listTransactions } from './transactions.queries.js';
import {
  confirmTransaction,
  previewTransaction,
  readIdempotencyKey,
} from './transactions.workflow.js';

/**
 * Preview / confirm / list for a set of transaction types. Mounted once for all types at
 * /transactions and again, restricted, at /sales, /purchases, /payments and /transfers.
 * Every route funnels into the same workflow and posting service.
 */
export function transactionWorkflowRouter(
  db: Db,
  secret: string,
  allowed: readonly TransactionType[],
): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const query = parseInput(transactionListQuerySchema, req.query);
    res.json(await listTransactions(db, actorOf(res).businessId, query, allowed));
  });

  router.post('/preview', async (req, res) => {
    res.json({ data: await previewTransaction(db, actorOf(res), req.body, secret, allowed) });
  });

  router.post('/', async (req, res) => {
    const actor = actorOf(res);
    const key = readIdempotencyKey(req.headers['idempotency-key']);
    const { id, replayed } = await confirmTransaction(db, actor, req.body, key, secret, allowed);
    res
      .status(replayed ? 200 : 201)
      .setHeader('Idempotent-Replayed', String(replayed))
      .json({ data: await getTransaction(db, actor.businessId, id) });
  });

  return router;
}

export function transactionsRouter(db: Db, secret: string): Router {
  const router = transactionWorkflowRouter(db, secret, TRANSACTION_TYPES);

  router.get('/:id', async (req, res) => {
    res.json({
      data: await getTransaction(db, actorOf(res).businessId, parseInput(idSchema, req.params.id)),
    });
  });

  /** Corrections append reversals; nothing is deleted. Owner only. */
  router.post('/:id/void', requireRole('OWNER'), async (req, res) => {
    const actor = actorOf(res);
    const id = parseInput(idSchema, req.params.id);
    const body = req.body && typeof req.body === 'object' ? (req.body as object) : {};
    await voidTransaction(db, actor, { ...body, transactionId: id });
    res.json({ data: await getTransaction(db, actor.businessId, id) });
  });

  return router;
}
