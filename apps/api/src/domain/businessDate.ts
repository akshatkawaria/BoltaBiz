import type { AgeingBucket } from '@boltabiz/shared';

/**
 * Business calendar dates ("2026-12-15"), in the business's own time zone. Due dates, "today"
 * and ageing all use these, never the server's time zone or UTC dates.
 */
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** The calendar date of an instant in a time zone (falls back to Asia/Kolkata if unknown). */
export function localDate(instant: Date, timezone: string = DEFAULT_TIMEZONE): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant);
  try {
    return format(timezone);
  } catch {
    return format(DEFAULT_TIMEZONE);
  }
}

const toUtc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const DAY = 86_400_000;

export function addDays(date: string, days: number): string {
  return new Date(toUtc(date) + days * DAY).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY);
}

/** A DATE column value (midnight UTC) as a calendar date, or null. */
export const dateOnly = (d: Date | null): string | null =>
  d ? d.toISOString().slice(0, 10) : null;
/** A calendar date for a DATE column. */
export const toDateColumn = (date: string) => new Date(`${date}T00:00:00Z`);

/** Days overdue on `today` (0 or less: not yet overdue); null without a due date. */
export function daysOverdue(dueDate: string | null, today: string): number | null {
  return dueDate ? daysBetween(dueDate, today) : null;
}

/**
 * Ageing of what is still unpaid on a bill: not yet due (incl. due today), 1–7, 8–15, 16–30,
 * 31–60, more than 60 days overdue, or no due date set.
 */
export function ageingBucket(dueDate: string | null, today: string): AgeingBucket {
  const d = daysOverdue(dueDate, today);
  if (d === null) return 'NO_DUE_DATE';
  if (d <= 0) return 'NOT_DUE';
  if (d <= 7) return 'DAYS_1_7';
  if (d <= 15) return 'DAYS_8_15';
  if (d <= 30) return 'DAYS_16_30';
  if (d <= 60) return 'DAYS_31_60';
  return 'DAYS_60_PLUS';
}

/**
 * A bill's due date: a date given on the bill, else its term, else the party's term, else the
 * business default — counted from the bill's own business date. None of them: no due date.
 */
export function resolveDueDate(input: {
  billDate: string;
  dueDate?: string | undefined;
  billTermDays?: number | undefined;
  partyTermDays?: number | null;
  businessTermDays?: number | null;
}): { dueDate: string | null; termDays: number | null } {
  if (input.dueDate) return { dueDate: input.dueDate, termDays: null };
  const term = input.billTermDays ?? input.partyTermDays ?? input.businessTermDays ?? null;
  return term === null
    ? { dueDate: null, termDays: null }
    : { dueDate: addDays(input.billDate, term), termDays: term };
}
