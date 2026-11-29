import type { ReminderKind, UdhaarSide } from '@boltabiz/shared';
import { addDays, daysBetween } from '../../domain/businessDate.js';

export type ReminderSchedule = {
  reminderDaysBefore: number;
  reminderDaysAfter: number;
  reminderRepeatDays: number;
  longOverdueDays: number;
  supplierDaysBefore: number;
};

export const DEFAULT_SCHEDULE: ReminderSchedule = {
  reminderDaysBefore: 3,
  reminderDaysAfter: 3,
  reminderRepeatDays: 7,
  longOverdueDays: 30,
  supplierDaysBefore: 3,
};

export type Occurrence = { kind: Exclude<ReminderKind, 'PROMISE_MISSED'>; scheduledOn: string };

/**
 * The reminder occurrence that applies to a bill on `today`: the latest scheduled one on or
 * before today (so a day the scheduler missed is caught up once, never replayed many times).
 *
 * Customers (default): 3 days before the due date, on it, 3 days after, then every 7 days.
 * Suppliers: N days before, on the due date, then every repeat-days while still unpaid.
 * Overdue by at least `longOverdueDays` at the occurrence date → LONG_OVERDUE.
 */
export function occurrenceFor(
  side: UdhaarSide,
  dueDate: string,
  today: string,
  s: ReminderSchedule,
): Occurrence | null {
  const before = side === 'RECEIVABLE' ? s.reminderDaysBefore : s.supplierDaysBefore;
  const start = addDays(dueDate, -before);
  if (today < start) return null;
  if (today < dueDate) return { kind: 'UPCOMING', scheduledOn: start };
  const firstOverdue = addDays(
    dueDate,
    side === 'RECEIVABLE' ? Math.max(1, s.reminderDaysAfter) : s.reminderRepeatDays,
  );
  if (today < firstOverdue) return { kind: 'DUE_TODAY', scheduledOn: dueDate };
  const k = Math.floor(daysBetween(firstOverdue, today) / s.reminderRepeatDays);
  const scheduledOn = addDays(firstOverdue, k * s.reminderRepeatDays);
  return {
    kind: daysBetween(dueDate, scheduledOn) >= s.longOverdueDays ? 'LONG_OVERDUE' : 'OVERDUE',
    scheduledOn,
  };
}

export const billKey = (o: Occurrence, billId: string) => `${o.kind}:${billId}:${o.scheduledOn}`;
export const promiseKey = (followUpId: string) => `PROMISE_MISSED:${followUpId}`;
