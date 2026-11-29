import { AGEING_BUCKETS, idSchema, UDHAAR_SIDES } from '@boltabiz/shared';
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { dec } from '../../domain/decimal.js';
import { remindersRouter } from '../reminders/reminders.routes.js';
import { whatsappRouter } from '../whatsapp/whatsapp.routes.js';
import { loadBills, loadPayments, suggestAllocations } from './openItems.js';
import { udhaarBills, udhaarOverview, udhaarParties, udhaarPartyDetail } from './udhaar.views.js';
import {
  applyAllocations,
  businessClock,
  changeDueDate,
  paymentDto,
  reconcile,
  setPartyTerms,
  updateSettings,
} from './udhaar.service.js';

const billsQuery = z.object({
  partyId: idSchema.optional(),
  side: z.enum(UDHAAR_SIDES).optional(),
  bucket: z.enum(AGEING_BUCKETS).optional(),
  open: z.enum(['true', 'false']).default('true'),
});

/** Bill-wise udhaar: due dates, ageing and payment allocations. */
export function udhaarRouter(db: Db): Router {
  const router = Router();
  router.use('/reminders', remindersRouter(db));
  router.use('/whatsapp', whatsappRouter(db));

  router.get('/settings', async (_req, res) => {
    const { businessId } = actorOf(res);
    const c = await businessClock(db, businessId);
    res.json({ data: c });
  });

  router.patch('/settings', async (req, res) => {
    res.json({ data: await updateSettings(db, actorOf(res), req.body) });
  });

  router.patch('/parties/:id/terms', async (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    res.json({ data: await setPartyTerms(db, actorOf(res), id, req.body) });
  });

  /** Totals, overdue, due soon and ageing for receivables and payables. */
  router.get('/overview', async (_req, res) => {
    res.json({ data: await udhaarOverview(db, actorOf(res).businessId) });
  });

  /** Customers or suppliers with outstanding, overdue and due dates; searchable and sortable. */
  router.get('/parties', async (req, res) => {
    res.json({ data: await udhaarParties(db, actorOf(res).businessId, req.query) });
  });

  router.get('/parties/:id', async (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    res.json({ data: await udhaarPartyDetail(db, actorOf(res).businessId, id) });
  });

  /** Bills (open by default), oldest first; filter by side, ageing bucket or party. */
  router.get('/bills', async (req, res) => {
    const { businessId } = actorOf(res);
    const q = parseInput(billsQuery, req.query);
    res.json({
      data: await udhaarBills(db, businessId, {
        ...(q.side && { side: q.side }),
        ...(q.bucket && { bucket: q.bucket }),
        ...(q.partyId && { partyId: q.partyId }),
        open: q.open === 'true',
      }),
    });
  });

  router.patch('/bills/:id/due-date', async (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    res.json({ data: await changeDueDate(db, actorOf(res), id, req.body) });
  });

  /** Who changed a bill's due date, when and why. */
  router.get('/bills/:id/due-date-history', async (req, res) => {
    const { businessId } = actorOf(res);
    const id = parseInput(idSchema, req.params.id);
    const rows = await db.dueDateChange.findMany({
      where: { businessId, transactionId: id },
      include: { changedBy: { select: { name: true } } },
      orderBy: { changedAt: 'desc' },
    });
    res.json({
      data: rows.map((r) => ({
        id: r.id,
        oldDueDate: r.oldDueDate?.toISOString().slice(0, 10) ?? null,
        newDueDate: r.newDueDate?.toISOString().slice(0, 10) ?? null,
        reason: r.reason,
        changedBy: r.changedBy.name,
        changedAt: r.changedAt.toISOString(),
      })),
    });
  });

  /** Payments with money not yet applied to bills, with a suggested (never automatic) split. */
  router.get('/on-account', async (req, res) => {
    const { businessId } = actorOf(res);
    const q = parseInput(billsQuery, req.query);
    const clock = await businessClock(db, businessId);
    const partyIds = q.partyId ? [q.partyId] : undefined;
    const [payments, bills] = await Promise.all([
      loadPayments(db, businessId, partyIds ? { partyIds } : {}),
      loadBills(db, businessId, { ...(partyIds && { partyIds }), openOnly: true }),
    ]);
    res.json({
      data: payments
        .filter((p) => p.unallocated.gt(0) && (!q.side || p.side === q.side))
        .map((p) => ({
          ...paymentDto(p, clock.timezone),
          suggested: suggestAllocations(
            bills.filter((b) => b.partyId === p.partyId && b.side === p.side),
            dec(p.unallocated),
          ),
        })),
    });
  });

  router.post('/allocations', async (req, res) => {
    res.status(201).json({ data: await applyAllocations(db, actorOf(res), req.body) });
  });

  /** Integrity check: bill-wise udhaar must add up to every party's ledger balance. */
  router.get('/reconcile', async (_req, res) => {
    const { businessId } = actorOf(res);
    res.json({ data: await reconcile(db, businessId) });
  });

  return router;
}
