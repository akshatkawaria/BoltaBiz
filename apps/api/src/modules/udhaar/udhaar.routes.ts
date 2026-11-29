import { idSchema, UDHAAR_SIDES } from '@boltabiz/shared';
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { dec } from '../../domain/decimal.js';
import { loadBills, loadPayments, suggestAllocations } from './openItems.js';
import {
  applyAllocations,
  billDto,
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
  open: z.enum(['true', 'false']).default('true'),
});

/** Bill-wise udhaar: due dates, ageing and payment allocations. */
export function udhaarRouter(db: Db): Router {
  const router = Router();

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

  /** Bills (open by default), oldest first. */
  router.get('/bills', async (req, res) => {
    const { businessId } = actorOf(res);
    const q = parseInput(billsQuery, req.query);
    const clock = await businessClock(db, businessId);
    const bills = await loadBills(db, businessId, {
      ...(q.partyId && { partyIds: [q.partyId] }),
      openOnly: q.open === 'true',
    });
    res.json({
      data: {
        today: clock.today,
        bills: bills.filter((b) => !q.side || b.side === q.side).map((b) => billDto(b, clock)),
      },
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
