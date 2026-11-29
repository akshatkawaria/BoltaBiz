import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../src/lib/dbReset.js';
import { AppError } from '../../src/lib/errors.js';
import { postTransaction, voidTransaction } from '../../src/modules/posting/posting.service.js';
import { runDaily, runReminders } from '../../src/modules/reminders/reminders.engine.js';
import {
  partyReminderHistory,
  recordFollowUp,
  reminderDashboard,
  snoozeReminder,
  updateReminderSettings,
} from '../../src/modules/reminders/reminders.service.js';
import { startReminderScheduler } from '../../src/modules/reminders/scheduler.js';
import { applyAllocations, updateSettings } from '../../src/modules/udhaar/udhaar.service.js';
import { createFixtureBusiness, type Fixture } from './fixtures.js';
import { createTestDb } from './testDb.js';

const db = createTestDb();
let f: Fixture;

/** Midday in India on a given date. */
const at = (date: string) => new Date(`${date}T06:30:00Z`);

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
  await postTransaction(db, f.owner, {
    type: 'OPENING_STOCK',
    lines: [
      { itemId: f.items.chana, godownId: f.godowns.g1, quantity: '200', unitId: f.units.bori },
    ],
  });
});

afterAll(async () => {
  await db.$disconnect();
});

/** ₹2,000 per bori, on credit, due on `dueDate`. */
const sale = async (dueDate: string | null, partyId = f.parties.customer, bori = '1') =>
  (
    await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId,
      occurredAt: '2026-11-01T06:00:00Z',
      ...(dueDate && { dueDate }),
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: bori,
          unitId: f.units.bori,
          rate: '50',
          rateUnitId: f.units.kg,
        },
      ],
    })
  ).transaction;

const payIn = async (amount: string, billId?: string, occurredAt?: string) =>
  (
    await postTransaction(db, f.owner, {
      type: 'PAYMENT_IN',
      partyId: f.parties.customer,
      amount,
      mode: 'UPI',
      ...(occurredAt && { occurredAt }),
      ...(billId && { allocations: [{ billId, amount }] }),
    })
  ).transaction;

const active = () =>
  db.reminder.findMany({
    where: { businessId: f.businessId, status: { in: ['OPEN', 'SNOOZED'] } },
    orderBy: { createdAt: 'asc' },
  });
const kinds = async () =>
  (await active()).map((r) => `${r.kind}@${r.scheduledOn.toISOString().slice(0, 10)}`);

const expectAppError = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).code).toBe(code);
};

describe('reminder generation over simulated days', () => {
  it('follows the bill through upcoming, due, overdue and long overdue — one active at a time', async () => {
    await sale('2026-11-20');
    await runReminders(db, f.businessId, at('2026-11-16'));
    expect(await kinds()).toEqual([]);
    await runReminders(db, f.businessId, at('2026-11-17'));
    expect(await kinds()).toEqual(['UPCOMING@2026-11-17']);
    await runReminders(db, f.businessId, at('2026-11-20'));
    expect(await kinds()).toEqual(['DUE_TODAY@2026-11-20']);
    await runReminders(db, f.businessId, at('2026-11-23'));
    expect(await kinds()).toEqual(['OVERDUE@2026-11-23']);
    await runReminders(db, f.businessId, at('2026-11-30'));
    expect(await kinds()).toEqual(['OVERDUE@2026-11-30']);
    await runReminders(db, f.businessId, at('2026-12-21'));
    expect(await kinds()).toEqual(['LONG_OVERDUE@2026-12-21']);
    const all = await db.reminder.findMany({ where: { businessId: f.businessId } });
    expect(all.filter((r) => r.status === 'SUPERSEDED')).toHaveLength(4);
  });

  it('is idempotent: running again, or concurrently, creates nothing new', async () => {
    await sale('2026-11-20');
    await sale('2026-11-21');
    const first = await runReminders(db, f.businessId, at('2026-11-20'));
    expect(first.created).toBe(2);
    const again = await runReminders(db, f.businessId, at('2026-11-20'));
    expect(again.created).toBe(0);
    await Promise.all([1, 2, 3].map(() => runReminders(db, f.businessId, at('2026-11-20'))));
    expect(await db.reminder.count()).toBe(2);
  });

  it('uses the business time zone for "today"', async () => {
    await sale('2026-11-20');
    // 19:00 UTC on 16 Nov is already 17 Nov (00:30) in India.
    await runReminders(db, f.businessId, new Date('2026-11-16T19:00:00Z'));
    expect(await kinds()).toEqual(['UPCOMING@2026-11-17']);
    await resetAllData(db);
    f = await createFixtureBusiness(db);
    await updateSettings(db, f.owner, { timezone: 'America/New_York' });
    await postTransaction(db, f.owner, {
      type: 'OPENING_STOCK',
      lines: [
        { itemId: f.items.chana, godownId: f.godowns.g1, quantity: '10', unitId: f.units.bori },
      ],
    });
    await sale('2026-11-20');
    await runReminders(db, f.businessId, new Date('2026-11-17T03:00:00Z')); // still 16 Nov in New York
    expect(await kinds()).toEqual([]);
  });

  it('never reminds about bills without a due date, cash sales or settled bills', async () => {
    await sale(null);
    const paidBill = await sale('2026-11-20');
    await payIn('2000', paidBill.id);
    await runReminders(db, f.businessId, at('2026-11-25'));
    expect(await kinds()).toEqual([]);
  });

  it('a paid or voided bill stops its reminders', async () => {
    const b1 = await sale('2026-11-20');
    const b2 = await sale('2026-11-20', f.parties.customer2);
    await runReminders(db, f.businessId, at('2026-11-24'));
    expect(await active()).toHaveLength(2);
    await payIn('2000', b1.id);
    await voidTransaction(db, f.owner, { transactionId: b2.id, reason: 'Wrong party' });
    const r = await runReminders(db, f.businessId, at('2026-11-24'));
    expect(r.closed).toBe(2);
    expect(await active()).toEqual([]);
    const cancelled = await db.reminder.findMany({ where: { status: 'CANCELLED' } });
    expect(cancelled.map((c) => c.resolution)).toEqual([
      'Bill paid or voided',
      'Bill paid or voided',
    ]);
    // A part payment does not stop reminders; it lowers what is left.
    const b3 = await sale('2026-11-20', f.parties.customer, '2');
    await payIn('1000', b3.id);
    await runReminders(db, f.businessId, at('2026-11-24'));
    const [left] = await active();
    expect(left!.outstanding.toFixed(2)).toBe('3000.00');
  });

  it('respects reminder settings and the on/off switch', async () => {
    await sale('2026-11-20');
    await updateReminderSettings(db, f.owner, { reminderDaysBefore: 1 });
    await runReminders(db, f.businessId, at('2026-11-18'));
    expect(await kinds()).toEqual([]);
    await updateReminderSettings(db, f.owner, { remindersEnabled: false });
    expect((await runReminders(db, f.businessId, at('2026-11-25'))).skipped).toBe(true);
    expect(await kinds()).toEqual([]);
    await expectAppError(
      updateReminderSettings(db, f.staff, { remindersEnabled: true }),
      'FORBIDDEN',
    );
    await expectAppError(
      updateReminderSettings(db, f.owner, { reminderRepeatDays: 0 }),
      'VALIDATION_ERROR',
    );
  });

  it('reminds about supplier payments before they are due', async () => {
    await postTransaction(db, f.owner, {
      type: 'PURCHASE',
      partyId: f.parties.supplier,
      dueDate: '2026-12-05',
      lines: [
        {
          itemId: f.items.cheeni,
          godownId: f.godowns.g1,
          quantity: '1',
          unitId: f.units.bori,
          rate: '3000',
        },
      ],
    });
    await runReminders(db, f.businessId, at('2026-12-02'));
    const [r] = await active();
    expect(r).toMatchObject({ side: 'PAYABLE', kind: 'UPCOMING', partyId: f.parties.supplier });
  });
});

describe('owner actions', () => {
  it('contacted closes the reminder; the next occurrence still comes', async () => {
    await sale('2026-11-20');
    await runReminders(db, f.businessId, at('2026-11-23'));
    const [r] = await active();
    await recordFollowUp(
      db,
      f.staff,
      {
        partyId: f.parties.customer,
        reminderId: r!.id,
        action: 'CONTACTED',
        channel: 'CALL',
        note: 'Will pay soon',
      },
      at('2026-11-23'),
    );
    expect(await active()).toEqual([]);
    await runReminders(db, f.businessId, at('2026-11-25'));
    expect(await active()).toEqual([]); // the handled occurrence is not raised again
    await runReminders(db, f.businessId, at('2026-11-30'));
    expect(await kinds()).toEqual(['OVERDUE@2026-11-30']);
  });

  it('no response keeps it open under "follow-up required"', async () => {
    await sale('2026-11-20');
    const d0 = await reminderDashboard(db, f.businessId, at('2026-11-23'));
    expect(d0.overdue).toHaveLength(1);
    await recordFollowUp(
      db,
      f.owner,
      {
        partyId: f.parties.customer,
        reminderId: d0.overdue[0]!.id,
        action: 'NO_RESPONSE',
        channel: 'CALL',
      },
      at('2026-11-23'),
    );
    const d1 = await reminderDashboard(db, f.businessId, at('2026-11-23'));
    expect(d1.overdue).toHaveLength(0);
    expect(d1.followUpRequired).toHaveLength(1);
    expect(d1.followUpRequired[0]!.lastFollowUp?.action).toBe('NO_RESPONSE');
  });

  it('a promise pauses reminders; a missed promise raises one reminder; a kept one does not', async () => {
    await sale('2026-11-20');
    await runReminders(db, f.businessId, at('2026-11-23'));
    await recordFollowUp(
      db,
      f.owner,
      {
        partyId: f.parties.customer,
        action: 'PROMISED',
        promisedDate: '2026-12-02',
        promisedAmount: '2000',
      },
      at('2026-11-23'),
    );
    expect(await active()).toEqual([]);
    // The 30 Nov occurrence is held back while the promise is pending.
    const d = await reminderDashboard(db, f.businessId, at('2026-11-30'));
    expect(await active()).toEqual([]);
    expect(d.promised).toEqual([
      expect.objectContaining({
        promisedDate: '2026-12-02',
        promisedAmount: '2000.00',
        outstandingNow: '2000.00',
      }),
    ]);
    // Not paid by 2 Dec → on 3 Dec the promise is missed (plus the regular overdue reminder).
    const missed = await reminderDashboard(db, f.businessId, at('2026-12-03'));
    expect(missed.followUpRequired.map((r) => r.kind)).toEqual(['PROMISE_MISSED']);
    expect(missed.followUpRequired[0]!.promise).toEqual({
      promisedDate: '2026-12-02',
      promisedAmount: '2000.00',
    });
    await runReminders(db, f.businessId, at('2026-12-03'));
    expect((await active()).filter((r) => r.kind === 'PROMISE_MISSED')).toHaveLength(1);
    // Paying closes both.
    await payIn('2000', undefined, '2026-12-03T08:00:00Z');
    await runReminders(db, f.businessId, at('2026-12-03'));
    // On-account money: the bill is still open bill-wise, but the promise is kept.
    expect((await active()).filter((r) => r.kind === 'PROMISE_MISSED')).toHaveLength(0);
  });

  it('a promise kept in time raises nothing', async () => {
    const b = await sale('2026-11-20');
    await recordFollowUp(
      db,
      f.owner,
      { partyId: f.parties.customer, action: 'PROMISED', promisedDate: '2026-11-28' },
      at('2026-11-21'),
    );
    await payIn('2000', b.id, '2026-11-27T06:00:00Z');
    await runReminders(db, f.businessId, at('2026-12-05'));
    expect(await active()).toEqual([]);
  });

  it('snooze and follow-up-later hide reminders until their date', async () => {
    await sale('2026-11-20');
    await runReminders(db, f.businessId, at('2026-11-23'));
    const [r] = await active();
    await expectAppError(
      snoozeReminder(db, f.owner, r!.id, { until: '2026-11-23' }, at('2026-11-23')),
      'VALIDATION_ERROR',
    );
    await snoozeReminder(
      db,
      f.owner,
      r!.id,
      { until: '2026-12-02', note: 'Travelling' },
      at('2026-11-23'),
    );
    const d = await reminderDashboard(db, f.businessId, at('2026-11-30'));
    expect(d.snoozed).toHaveLength(1);
    expect(d.overdue).toHaveLength(0);
    // Snooze respected: the 30 Nov occurrence does not appear while snoozed.
    expect(await kinds()).toEqual(['OVERDUE@2026-11-23']);
    // On 2 Dec the snooze ends and the newest occurrence replaces it.
    const after = await reminderDashboard(db, f.businessId, at('2026-12-02'));
    expect(after.snoozed).toHaveLength(0);
    expect(after.overdue.map((x) => `${x.kind}@${x.scheduledOn}`)).toEqual(['OVERDUE@2026-11-30']);

    await recordFollowUp(
      db,
      f.owner,
      { partyId: f.parties.customer, action: 'FOLLOW_UP_LATER', followUpOn: '2026-12-10' },
      at('2026-12-02'),
    );
    expect((await active()).every((x) => x.status === 'SNOOZED')).toBe(true);
  });

  it('validates follow-ups and keeps them as append-only history with outstanding at the time', async () => {
    await sale('2026-11-20');
    await expectAppError(
      recordFollowUp(
        db,
        f.owner,
        { partyId: f.parties.customer, action: 'PROMISED' },
        at('2026-11-23'),
      ),
      'VALIDATION_ERROR',
    );
    await expectAppError(
      recordFollowUp(
        db,
        f.owner,
        { partyId: f.parties.customer, action: 'PROMISED', promisedDate: '2026-11-01' },
        at('2026-11-23'),
      ),
      'VALIDATION_ERROR',
    );
    const other = await createFixtureBusiness(db, 'Other');
    await expectAppError(
      recordFollowUp(
        db,
        other.owner,
        { partyId: f.parties.customer, action: 'CONTACTED' },
        at('2026-11-23'),
      ),
      'NOT_FOUND',
    );
    await recordFollowUp(
      db,
      f.owner,
      { partyId: f.parties.customer, action: 'CONTACTED', channel: 'VISIT' },
      at('2026-11-23'),
    );
    const h = await partyReminderHistory(db, f.businessId, f.parties.customer);
    expect(h.followUps).toEqual([
      expect.objectContaining({
        action: 'CONTACTED',
        channel: 'VISIT',
        outstanding: '2000.00',
        by: 'Owner',
      }),
    ]);
    await expect(db.followUp.deleteMany({})).rejects.toThrow();
    await expect(db.followUp.updateMany({ data: { note: 'x' } })).rejects.toThrow();
  });
});

describe('scheduler', () => {
  it('runs each business once a day, records the run and retries after a failure', async () => {
    await sale('2026-11-20');
    const day = at('2026-11-23');
    expect(await runDaily(db, f.businessId, day)).toBe('ran');
    expect(await runDaily(db, f.businessId, day)).toBe('already-done');
    const run = await db.reminderRun.findFirstOrThrow({ where: { businessId: f.businessId } });
    expect(run).toMatchObject({ status: 'SUCCEEDED', attempts: 1, created: 1 });
    // A failed run is recorded and retried on the next tick (simulated by a FAILED record).
    await db.reminderRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', lastError: 'boom' },
    });
    expect(await runDaily(db, f.businessId, day)).toBe('ran');
    await db.reminderRun.update({ where: { id: run.id }, data: { status: 'FAILED', attempts: 5 } });
    expect(await runDaily(db, f.businessId, day)).toBe('gave-up');
    expect(await db.reminder.count()).toBe(1);
  });

  it('a scheduler tick covers every business with reminders on, and survives a restart', async () => {
    await sale('2026-11-20');
    const other = await createFixtureBusiness(db, 'Paused Traders');
    await db.business.update({
      where: { id: other.businessId },
      data: { remindersEnabled: false },
    });
    const logger = pino({ level: 'silent' });
    const s1 = startReminderScheduler(db, logger, {
      intervalMs: 3_600_000,
      now: () => at('2026-11-23'),
    });
    await s1.tick();
    s1.stop();
    // "Restart": a new scheduler on the same day changes nothing.
    const s2 = startReminderScheduler(db, logger, {
      intervalMs: 3_600_000,
      now: () => at('2026-11-23'),
    });
    await s2.tick();
    s2.stop();
    expect(await db.reminder.count()).toBe(1);
    expect(await db.reminderRun.count({ where: { businessId: other.businessId } })).toBe(0);
  });
});

describe('advances', () => {
  it('on-account money applied by the owner settles the bill and stops reminders', async () => {
    const b = await sale('2026-11-20');
    const p = await payIn('2000');
    await runReminders(db, f.businessId, at('2026-11-23'));
    expect(await active()).toHaveLength(1);
    await applyAllocations(db, f.owner, {
      paymentId: p.id,
      allocations: [{ billId: b.id, amount: '2000' }],
    });
    await runReminders(db, f.businessId, at('2026-11-23'));
    expect(await active()).toEqual([]);
  });
});
