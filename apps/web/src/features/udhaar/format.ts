import type { AgeingBucket, Bill } from './types';
import type { Tone } from '../../components/ui';

/** A calendar date ("2026-11-29") shown in the user's language; never shifted by time zone. */
export function formatDate(date: string | null | undefined, lang: 'hi' | 'en'): string {
  if (!date) return '';
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

export const BUCKET_TONE: Record<AgeingBucket, Tone> = {
  NOT_DUE: 'green',
  DAYS_1_7: 'amber',
  DAYS_8_15: 'amber',
  DAYS_16_30: 'red',
  DAYS_31_60: 'red',
  DAYS_60_PLUS: 'red',
  NO_DUE_DATE: 'stone',
};

export const STATUS_TONE: Record<Bill['status'], Tone> = {
  UNPAID: 'red',
  PARTLY_PAID: 'amber',
  SETTLED: 'green',
};

/** Money in paise-safe string arithmetic for form fields (two decimals). */
export const toPaise = (v: string): number => Math.round(Number(v || '0') * 100);
export const fromPaise = (p: number): string => (p / 100).toFixed(2);

/** Oldest-due first (no due date last), the same order the server suggests. */
export function fillOldestFirst(bills: readonly Bill[], amount: string): Record<string, string> {
  const sorted = [...bills]
    .filter((b) => toPaise(b.outstanding) > 0)
    .sort(
      (a, b) =>
        (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31') ||
        a.occurredAt.localeCompare(b.occurredAt) ||
        a.voucherNo - b.voucherNo,
    );
  let left = toPaise(amount);
  const out: Record<string, string> = {};
  for (const b of sorted) {
    if (left <= 0) break;
    const take = Math.min(left, toPaise(b.outstanding));
    out[b.id] = fromPaise(take);
    left -= take;
  }
  return out;
}
