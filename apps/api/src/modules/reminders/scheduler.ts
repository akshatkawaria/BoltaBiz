import type { Logger } from 'pino';
import type { Db } from '../../lib/prisma.js';
import { runDaily } from './reminders.engine.js';

/**
 * Background reminder scheduler. Every tick it runs each business's reminders once for that
 * business's local day (recorded in reminder_runs), retrying failed runs on later ticks. All
 * state is in the database, so restarts and several server instances are safe: the daily run
 * record and the per-occurrence dedupe key prevent duplicates.
 */
export function startReminderScheduler(
  db: Db,
  logger: Logger,
  opts: { intervalMs?: number; now?: () => Date } = {},
): { stop: () => void; tick: () => Promise<void> } {
  const intervalMs = opts.intervalMs ?? 15 * 60_000;
  const now = opts.now ?? (() => new Date());
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const businesses = await db.business.findMany({
        where: { remindersEnabled: true },
        select: { id: true },
      });
      for (const b of businesses) {
        try {
          const result = await runDaily(db, b.id, now());
          if (result === 'gave-up')
            logger.warn({ businessId: b.id }, 'Reminder run failed too often today; giving up');
        } catch (err) {
          logger.error({ err, businessId: b.id }, 'Reminder run failed; will retry');
        }
      }
    } catch (err) {
      logger.error({ err }, 'Reminder scheduler tick failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  setTimeout(() => void tick(), 5_000).unref();
  return { stop: () => clearInterval(timer), tick };
}
