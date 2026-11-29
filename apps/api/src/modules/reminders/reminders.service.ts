import {
  followUpSchema,
  reminderSettingsSchema,
  snoozeSchema,
  type UdhaarSide,
} from '@boltabiz/shared';
import { dateOnly, toDateColumn } from '../../domain/businessDate.js';
import { ZERO } from '../../domain/decimal.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { loadBills, loadPayments } from '../udhaar/openItems.js';
import { sidesByParty } from '../udhaar/udhaar.service.js';
import { loadPromises, reminderContext, runReminders } from './reminders.engine.js';

const ACTIVE = ['OPEN', 'SNOOZED'] as const;

async function partySideOutstanding(db: Db, businessId: string, partyId: string) {
  const [bills, payments] = await Promise.all([
    loadBills(db, businessId, { partyIds: [partyId], openOnly: true }),
    loadPayments(db, businessId, { partyIds: [partyId] }),
  ]);
  const s = sidesByParty(bills, payments).get(partyId);
  return (side: UdhaarSide) => s?.[side].net ?? ZERO;
}

export async function getReminderSettings(db: Db, businessId: string) {
  return db.business.findUniqueOrThrow({
    where: { id: businessId },
    select: {
      remindersEnabled: true,
      reminderDaysBefore: true,
      reminderDaysAfter: true,
      reminderRepeatDays: true,
      longOverdueDays: true,
      supplierDaysBefore: true,
    },
  });
}

export async function updateReminderSettings(db: Db, actor: ActorContext, raw: unknown) {
  if (actor.role !== 'OWNER')
    throw new AppError('FORBIDDEN', 'Only the owner can change reminder settings');
  const input = parseInput(reminderSettingsSchema, raw);
  await db.business.update({ where: { id: actor.businessId }, data: input });
  return getReminderSettings(db, actor.businessId);
}

/**
 * The reminder dashboard. Brings reminders up to date first (idempotent), so what is shown is
 * never stale even if the background scheduler has not run yet today.
 */
export async function reminderDashboard(db: Db, businessId: string, now = new Date()) {
  await runReminders(db, businessId, now);
  const { today } = await reminderContext(db, businessId, now);
  const [reminders, bills, payments] = await Promise.all([
    db.reminder.findMany({
      where: { businessId, status: { in: [...ACTIVE] } },
      include: {
        party: { select: { id: true, name: true, phone: true } },
        bill: { select: { id: true, voucherNo: true, type: true } },
        followUp: { select: { promisedDate: true, promisedAmount: true, createdAt: true } },
        followUps: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { action: true, createdAt: true, note: true },
        },
        _count: { select: { followUps: true } },
      },
      orderBy: [{ scheduledOn: 'asc' }, { createdAt: 'asc' }],
    }),
    loadBills(db, businessId, { openOnly: true }),
    loadPayments(db, businessId),
  ]);
  const billNow = new Map(bills.map((b) => [b.id, b.outstanding]));
  const sides = sidesByParty(bills, payments);
  const outstandingOf = (partyId: string, side: UdhaarSide) =>
    sides.get(partyId)?.[side].net ?? ZERO;

  const rows = reminders.map((r) => ({
    id: r.id,
    kind: r.kind,
    side: r.side,
    status: r.status,
    scheduledOn: dateOnly(r.scheduledOn)!,
    snoozedUntil: dateOnly(r.snoozedUntil),
    billDueDate: dateOnly(r.billDueDate),
    outstandingAtReminder: r.outstanding.toFixed(2),
    outstandingNow: (r.billId
      ? (billNow.get(r.billId) ?? ZERO)
      : outstandingOf(r.partyId, r.side)
    ).toFixed(2),
    party: r.party,
    bill: r.bill,
    promise: r.followUp && {
      promisedDate: dateOnly(r.followUp.promisedDate),
      promisedAmount: r.followUp.promisedAmount?.toFixed(2) ?? null,
    },
    followUpCount: r._count.followUps,
    lastFollowUp: r.followUps[0]
      ? { ...r.followUps[0], createdAt: r.followUps[0].createdAt.toISOString() }
      : null,
  }));
  type Row = (typeof rows)[number];
  const open = rows.filter((r) => r.status === 'OPEN');
  const needsFollowUp = (r: Row) => r.kind === 'PROMISE_MISSED' || r.followUpCount > 0;

  const promises = (await loadPromises(db, businessId, outstandingOf)).filter(
    (p) => !p.kept && p.promisedDate >= today,
  );
  const names = new Map(
    (
      await db.party.findMany({
        where: { businessId, id: { in: promises.map((p) => p.partyId) } },
        select: { id: true, name: true, phone: true },
      })
    ).map((p) => [p.id, p]),
  );

  return {
    today,
    dueToday: open.filter((r) => r.kind === 'DUE_TODAY' && !needsFollowUp(r)),
    dueSoon: open.filter((r) => r.kind === 'UPCOMING' && !needsFollowUp(r)),
    overdue: open.filter(
      (r) => (r.kind === 'OVERDUE' || r.kind === 'LONG_OVERDUE') && !needsFollowUp(r),
    ),
    followUpRequired: open.filter(needsFollowUp),
    promised: promises.map((p) => ({
      followUpId: p.followUpId,
      party: names.get(p.partyId) ?? { id: p.partyId, name: '', phone: null },
      side: p.side,
      promisedDate: p.promisedDate,
      promisedAmount: p.promisedAmount?.toFixed(2) ?? null,
      paidSince: p.paidSince.toFixed(2),
      outstandingNow: outstandingOf(p.partyId, p.side).toFixed(2),
    })),
    snoozed: rows.filter((r) => r.status === 'SNOOZED'),
  };
}

/**
 * Records what was done about udhaar and updates the reminders it concerns (one reminder if
 * given, else every active reminder of that party and side). Never posts money: "payment
 * received" only closes reminders; the payment itself is recorded through /payments.
 */
export async function recordFollowUp(db: Db, actor: ActorContext, raw: unknown, now = new Date()) {
  const input = parseInput(followUpSchema, raw);
  const { businessId } = actor;
  const party = await db.party.findUnique({
    where: { businessId_id: { businessId, id: input.partyId } },
    select: { id: true },
  });
  if (!party) throw new AppError('NOT_FOUND', 'Party not found');
  const { today } = await reminderContext(db, businessId, now);
  if (input.action === 'PROMISED' && input.promisedDate! < today)
    throw new AppError('VALIDATION_ERROR', 'A promised date cannot be in the past');
  if (input.action === 'FOLLOW_UP_LATER' && input.followUpOn! <= today)
    throw new AppError('VALIDATION_ERROR', 'Pick a later date to follow up');
  if (input.billId) {
    const [bill] = await loadBills(db, businessId, { billIds: [input.billId] });
    if (!bill || bill.partyId !== input.partyId)
      throw new AppError('VALIDATION_ERROR', 'That bill is not a bill of this party');
  }
  const outstanding = (await partySideOutstanding(db, businessId, input.partyId))(input.side);

  return db.$transaction(async (tx) => {
    if (input.reminderId) {
      const r = await tx.reminder.findFirst({
        where: { businessId, id: input.reminderId, partyId: input.partyId },
      });
      if (!r) throw new AppError('NOT_FOUND', 'Reminder not found for this party');
    }
    const followUp = await tx.followUp.create({
      data: {
        businessId,
        partyId: input.partyId,
        side: input.side,
        billId: input.billId ?? null,
        reminderId: input.reminderId ?? null,
        action: input.action,
        channel: input.channel ?? null,
        promisedDate: input.promisedDate ? toDateColumn(input.promisedDate) : null,
        promisedAmount: input.promisedAmount ?? null,
        followUpOn: input.followUpOn ? toDateColumn(input.followUpOn) : null,
        note: input.note ?? null,
        outstanding: outstanding.toFixed(2),
        createdById: actor.userId,
      },
    });
    const target = {
      businessId,
      status: { in: [...ACTIVE] },
      ...(input.reminderId
        ? { id: input.reminderId }
        : { partyId: input.partyId, side: input.side }),
    };
    const resolved = { resolvedById: actor.userId, resolvedAt: now };
    switch (input.action) {
      case 'CONTACTED':
        await tx.reminder.updateMany({
          where: target,
          data: { status: 'DONE', resolution: 'Contacted', ...resolved },
        });
        break;
      case 'PAYMENT_RECEIVED':
        await tx.reminder.updateMany({
          where: target,
          data: { status: 'DONE', resolution: 'Payment received', ...resolved },
        });
        break;
      case 'PROMISED':
        // The promise is tracked from here: reminders pause until the promised date.
        await tx.reminder.updateMany({
          where: {
            businessId,
            partyId: input.partyId,
            side: input.side,
            status: { in: [...ACTIVE] },
          },
          data: {
            status: 'DONE',
            resolution: `Promised to pay by ${input.promisedDate}`,
            ...resolved,
          },
        });
        break;
      case 'FOLLOW_UP_LATER':
        await tx.reminder.updateMany({
          where: target,
          data: { status: 'SNOOZED', snoozedUntil: toDateColumn(input.followUpOn!) },
        });
        break;
      case 'NO_RESPONSE':
        // Stays open, now listed under "follow-up required".
        break;
    }
    return { id: followUp.id, action: followUp.action };
  });
}

export async function snoozeReminder(
  db: Db,
  actor: ActorContext,
  reminderId: string,
  raw: unknown,
  now = new Date(),
) {
  const input = parseInput(snoozeSchema, raw);
  const { today } = await reminderContext(db, actor.businessId, now);
  if (input.until <= today) throw new AppError('VALIDATION_ERROR', 'Snooze until a later date');
  return db.$transaction(async (tx) => {
    const r = await tx.reminder.findFirst({
      where: { businessId: actor.businessId, id: reminderId, status: { in: [...ACTIVE] } },
    });
    if (!r) throw new AppError('NOT_FOUND', 'No active reminder with this id');
    await tx.reminder.update({
      where: { id: r.id },
      data: { status: 'SNOOZED', snoozedUntil: toDateColumn(input.until) },
    });
    await tx.followUp.create({
      data: {
        businessId: actor.businessId,
        partyId: r.partyId,
        side: r.side,
        billId: r.billId,
        reminderId: r.id,
        action: 'SNOOZED',
        followUpOn: toDateColumn(input.until),
        note: input.note ?? null,
        outstanding: r.outstanding,
        createdById: actor.userId,
      },
    });
    return { id: r.id, snoozedUntil: input.until };
  });
}

/** Reminders and follow-ups of one party, newest first: the follow-up history. */
export async function partyReminderHistory(db: Db, businessId: string, partyId: string) {
  const party = await db.party.findUnique({
    where: { businessId_id: { businessId, id: partyId } },
    select: { id: true },
  });
  if (!party) throw new AppError('NOT_FOUND', 'Party not found');
  const [reminders, followUps] = await Promise.all([
    db.reminder.findMany({
      where: { businessId, partyId },
      include: { bill: { select: { voucherNo: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.followUp.findMany({
      where: { businessId, partyId },
      include: {
        createdBy: { select: { name: true } },
        bill: { select: { voucherNo: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);
  return {
    reminders: reminders.map((r) => ({
      id: r.id,
      kind: r.kind,
      side: r.side,
      status: r.status,
      scheduledOn: dateOnly(r.scheduledOn),
      billVoucherNo: r.bill?.voucherNo ?? null,
      billDueDate: dateOnly(r.billDueDate),
      outstanding: r.outstanding.toFixed(2),
      snoozedUntil: dateOnly(r.snoozedUntil),
      resolution: r.resolution,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
    })),
    followUps: followUps.map((f) => ({
      id: f.id,
      action: f.action,
      side: f.side,
      channel: f.channel,
      billVoucherNo: f.bill?.voucherNo ?? null,
      reminderId: f.reminderId,
      promisedDate: dateOnly(f.promisedDate),
      promisedAmount: f.promisedAmount?.toFixed(2) ?? null,
      followUpOn: dateOnly(f.followUpOn),
      note: f.note,
      outstanding: f.outstanding.toFixed(2),
      by: f.createdBy.name,
      createdAt: f.createdAt.toISOString(),
    })),
  };
}
