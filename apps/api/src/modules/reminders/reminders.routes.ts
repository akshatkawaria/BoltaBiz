import { idSchema } from '@boltabiz/shared';
import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf, requireRole } from '../../middleware/auth.js';
import { runReminders } from './reminders.engine.js';
import {
  getReminderSettings,
  partyReminderHistory,
  recordFollowUp,
  reminderDashboard,
  snoozeReminder,
  updateReminderSettings,
} from './reminders.service.js';

/** Internal udhaar reminders (mounted at /udhaar/reminders). Nothing is sent to customers. */
export function remindersRouter(db: Db): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    res.json({ data: await reminderDashboard(db, actorOf(res).businessId) });
  });

  router.get('/settings', async (_req, res) => {
    res.json({ data: await getReminderSettings(db, actorOf(res).businessId) });
  });

  router.patch('/settings', async (req, res) => {
    res.json({ data: await updateReminderSettings(db, actorOf(res), req.body) });
  });

  /** Bring reminders up to date now (also done by the scheduler and on every dashboard view). */
  router.post('/run', requireRole('OWNER'), async (_req, res) => {
    res.json({ data: await runReminders(db, actorOf(res).businessId) });
  });

  router.post('/follow-ups', async (req, res) => {
    res.status(201).json({ data: await recordFollowUp(db, actorOf(res), req.body) });
  });

  router.post('/:id/snooze', async (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    res.json({ data: await snoozeReminder(db, actorOf(res), id, req.body) });
  });

  router.get('/history/:partyId', async (req, res) => {
    const id = parseInput(idSchema, req.params.partyId);
    res.json({ data: await partyReminderHistory(db, actorOf(res).businessId, id) });
  });

  return router;
}
