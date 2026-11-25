import { idSchema } from '@boltabiz/shared';
import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import * as audits from './audits.service.js';

const id = (raw: unknown) => parseInput(idSchema, raw);

/**
 * Stock audit and reconciliation. Any member may count; only the owner approves or cancels.
 * Approval posts through the posting engine; nothing here writes stock directly.
 */
export function auditsRouter(db: Db): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    res.json({ data: await audits.listAudits(db, actorOf(res).businessId, req.query) });
  });

  router.post('/', async (req, res) => {
    const audit = await audits.createAudit(db, actorOf(res), req.body);
    res.status(201).json({ data: await audits.getAuditView(db, audit.businessId, audit.id) });
  });

  router.get('/:id', async (req, res) => {
    res.json({ data: await audits.getAuditView(db, actorOf(res).businessId, id(req.params.id)) });
  });

  /** The reconciliation report: counts, differences in every unit, reasons, before → after. */
  router.get('/:id/report', async (req, res) => {
    res.json({ data: await audits.getAuditView(db, actorOf(res).businessId, id(req.params.id)) });
  });

  router.put('/:id/counts', async (req, res) => {
    res.json({ data: await audits.recordCounts(db, actorOf(res), id(req.params.id), req.body) });
  });

  router.delete('/:id/counts/:itemId', async (req, res) => {
    res.json({
      data: await audits.removeCount(db, actorOf(res), id(req.params.id), id(req.params.itemId)),
    });
  });

  router.post('/:id/approve', async (req, res) => {
    res.json({ data: await audits.approveAudit(db, actorOf(res), id(req.params.id), req.body) });
  });

  router.post('/:id/cancel', async (req, res) => {
    res.json({ data: await audits.cancelAudit(db, actorOf(res), id(req.params.id), req.body) });
  });

  return router;
}
