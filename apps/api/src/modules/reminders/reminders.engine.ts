import type { UdhaarSide } from '@boltabiz/shared';
import { addDays, dateOnly, localDate, toDateColumn } from '../../domain/businessDate.js';
import { dec, ZERO, type Dec } from '../../domain/decimal.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/prisma.js';
import { loadBills, loadPayments } from '../udhaar/openItems.js';
import { sidesByParty } from '../udhaar/udhaar.service.js';
import { billKey, occurrenceFor, promiseKey, type ReminderSchedule } from './schedule.js';

type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];

const ACTIVE = ['OPEN', 'SNOOZED'] as const;

export type RunResult = { today: string; created: number; closed: number; skipped: boolean };

/** Today in the business's own calendar, plus its reminder schedule. */
export async function reminderContext(db: Db | Tx, businessId: string, now: Date) {
  const b = await db.business.findUniqueOrThrow({
    where: { id: businessId },
    select: {
      timezone: true,
      remindersEnabled: true,
      reminderDaysBefore: true,
      reminderDaysAfter: true,
      reminderRepeatDays: true,
      longOverdueDays: true,
      supplierDaysBefore: true,
    },
  });
  return { ...b, today: localDate(now, b.timezone) };
}

type PromiseState = {
  followUpId: string;
  partyId: string;
  side: UdhaarSide;
  promisedDate: string;
  promisedAmount: Dec | null;
  createdAt: Date;
  /** Paid since the promise was made, on the same side. */
  paidSince: Dec;
  kept: boolean;
};

/**
 * The latest promise of each party and side, and whether it was kept: payments of at least the
 * promised amount (any payment, if no amount was promised) since it was made, or nothing left
 * to pay. A newer promise replaces an older one.
 */
export async function loadPromises(
  db: Db | Tx,
  businessId: string,
  outstandingOf: (partyId: string, side: UdhaarSide) => Dec,
  partyIds?: string[],
): Promise<PromiseState[]> {
  const rows = await db.followUp.findMany({
    where: { businessId, action: 'PROMISED', ...(partyIds && { partyId: { in: partyIds } }) },
    orderBy: { createdAt: 'desc' },
  });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows)
    if (!latest.has(`${r.partyId}:${r.side}`)) latest.set(`${r.partyId}:${r.side}`, r);
  if (latest.size === 0) return [];
  const payments = await loadPayments(db, businessId, {
    partyIds: [...new Set([...latest.values()].map((r) => r.partyId))],
  });
  return [...latest.values()].map((r) => {
    const paidSince = payments
      .filter((p) => p.partyId === r.partyId && p.side === r.side && p.occurredAt >= r.createdAt)
      .reduce((s, p) => s.plus(p.amount), ZERO);
    const amount = r.promisedAmount ? dec(r.promisedAmount) : null;
    const kept =
      outstandingOf(r.partyId, r.side).lte(0) || (amount ? paidSince.gte(amount) : paidSince.gt(0));
    return {
      followUpId: r.id,
      partyId: r.partyId,
      side: r.side,
      promisedDate: dateOnly(r.promisedDate)!,
      promisedAmount: amount,
      createdAt: r.createdAt,
      paidSince,
      kept,
    };
  });
}

/**
 * Brings a business's reminders up to date for its local "today". Idempotent and safe to run
 * any number of times, concurrently or after a restart:
 *
 * - each occurrence has a unique dedupe key, and runs of one business are serialised by an
 *   advisory lock;
 * - reminders of bills that are paid or voided are cancelled; a newer occurrence supersedes an
 *   older one of the same bill; snoozes are respected and expire on their date;
 * - while a promise to pay is pending, no new reminders are raised for that party and side; a
 *   missed promise raises one PROMISE_MISSED reminder.
 */
export async function runReminders(
  db: Db,
  businessId: string,
  now = new Date(),
): Promise<RunResult> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'reminders:' + businessId}))`;
      const ctx = await reminderContext(tx, businessId, now);
      const today = ctx.today;
      if (!ctx.remindersEnabled) return { today, created: 0, closed: 0, skipped: true };
      const schedule: ReminderSchedule = ctx;

      // One connection per transaction: queries run one after another.
      const bills = await loadBills(tx, businessId, { openOnly: true });
      const payments = await loadPayments(tx, businessId);
      const active = await tx.reminder.findMany({
        where: { businessId, status: { in: [...ACTIVE] } },
      });
      const sides = sidesByParty(bills, payments);
      const outstandingOf = (partyId: string, side: UdhaarSide) =>
        sides.get(partyId)?.[side].net ?? ZERO;
      const openBillIds = new Set(bills.map((b) => b.id));
      const promises = await loadPromises(tx, businessId, outstandingOf);
      const pendingPromise = new Set(
        promises
          .filter((p) => !p.kept && p.promisedDate >= today)
          .map((p) => `${p.partyId}:${p.side}`),
      );
      const keptPromise = new Set(promises.filter((p) => p.kept).map((p) => p.followUpId));
      const latestPromiseIds = new Set(promises.map((p) => p.followUpId));

      let closed = 0;
      const close = async (
        ids: string[],
        status: 'CANCELLED' | 'SUPERSEDED',
        resolution: string,
      ) => {
        if (ids.length === 0) return;
        const r = await tx.reminder.updateMany({
          where: { businessId, id: { in: ids }, status: { in: [...ACTIVE] } },
          data: { status, resolution, resolvedAt: now },
        });
        closed += r.count;
      };

      // 1. Stale reminders: bill paid or voided; promise kept, replaced or nothing left to pay.
      await close(
        active.filter((r) => r.billId && !openBillIds.has(r.billId)).map((r) => r.id),
        'CANCELLED',
        'Bill paid or voided',
      );
      await close(
        active
          .filter(
            (r) =>
              r.kind === 'PROMISE_MISSED' &&
              r.followUpId &&
              (keptPromise.has(r.followUpId) ||
                !latestPromiseIds.has(r.followUpId) ||
                outstandingOf(r.partyId, r.side).lte(0)),
          )
          .map((r) => r.id),
        'CANCELLED',
        'Promise kept, replaced, or nothing left to pay',
      );

      // 2. Snoozes that have ended come back.
      await tx.reminder.updateMany({
        where: { businessId, status: 'SNOOZED', snoozedUntil: { lte: toDateColumn(today) } },
        data: { status: 'OPEN', snoozedUntil: null },
      });

      // 3. New occurrences for bills with a due date.
      const stillActive = await tx.reminder.findMany({
        where: { businessId, status: { in: [...ACTIVE] } },
        select: { id: true, billId: true, dedupeKey: true, status: true },
      });
      const toCreate: Prisma.ReminderCreateManyInput[] = [];
      const superseded: { ids: string[]; key: string }[] = [];
      for (const b of bills) {
        if (!b.dueDate) continue; // never invent a due date
        if (pendingPromise.has(`${b.partyId}:${b.side}`)) continue;
        const occ = occurrenceFor(b.side, b.dueDate, today, schedule);
        if (!occ) continue;
        const key = billKey(occ, b.id);
        const mine = stillActive.filter((r) => r.billId === b.id);
        if (mine.some((r) => r.status === 'SNOOZED')) continue; // respect the snooze
        if (mine.some((r) => r.dedupeKey === key)) continue;
        if (mine.length) superseded.push({ ids: mine.map((r) => r.id), key });
        toCreate.push({
          businessId,
          partyId: b.partyId,
          billId: b.id,
          side: b.side,
          kind: occ.kind,
          scheduledOn: toDateColumn(occ.scheduledOn),
          billDueDate: toDateColumn(b.dueDate),
          outstanding: b.outstanding.toFixed(2),
          dedupeKey: key,
        });
      }

      // 4. Missed promises (the day after the promised date, still unpaid).
      for (const p of promises) {
        if (p.kept || p.promisedDate >= today) continue;
        if (outstandingOf(p.partyId, p.side).lte(0)) continue;
        toCreate.push({
          businessId,
          partyId: p.partyId,
          followUpId: p.followUpId,
          side: p.side,
          kind: 'PROMISE_MISSED',
          scheduledOn: toDateColumn(addDays(p.promisedDate, 1)),
          billDueDate: null,
          outstanding: outstandingOf(p.partyId, p.side).toFixed(2),
          dedupeKey: promiseKey(p.followUpId),
        });
      }

      // Already-handled occurrences (DONE / CANCELLED) keep their key, so they are not re-raised.
      const { count } = await tx.reminder.createMany({ data: toCreate, skipDuplicates: true });
      // An older occurrence of a bill is superseded once its newer one exists.
      if (superseded.length) {
        const present = new Set(
          (
            await tx.reminder.findMany({
              where: { businessId, dedupeKey: { in: superseded.map((s) => s.key) } },
              select: { dedupeKey: true },
            })
          ).map((r) => r.dedupeKey),
        );
        await close(
          superseded.filter((s) => present.has(s.key)).flatMap((s) => s.ids),
          'SUPERSEDED',
          'A newer reminder replaced this one',
        );
      }
      return { today, created: count, closed, skipped: false };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

/**
 * Runs a business's reminders once per business-local day, recording the run so it is not
 * repeated after it succeeds and is retried (up to `maxAttempts`) when it fails.
 */
export async function runDaily(
  db: Db,
  businessId: string,
  now = new Date(),
  maxAttempts = 5,
): Promise<'ran' | 'already-done' | 'gave-up'> {
  const { today } = await reminderContext(db, businessId, now);
  const runDate = toDateColumn(today);
  const run = await db.reminderRun.upsert({
    where: { businessId_runDate: { businessId, runDate } },
    create: { businessId, runDate, status: 'PENDING' },
    update: {},
  });
  if (run.status === 'SUCCEEDED') return 'already-done';
  if (run.attempts >= maxAttempts) return 'gave-up';
  await db.reminderRun.update({
    where: { id: run.id },
    data: { status: 'RUNNING', attempts: { increment: 1 }, startedAt: now },
  });
  try {
    const r = await runReminders(db, businessId, now);
    await db.reminderRun.update({
      where: { id: run.id },
      data: {
        status: 'SUCCEEDED',
        created: r.created,
        closed: r.closed,
        lastError: null,
        finishedAt: new Date(),
      },
    });
    return 'ran';
  } catch (error) {
    await db.reminderRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        finishedAt: new Date(),
      },
    });
    throw error;
  }
}
