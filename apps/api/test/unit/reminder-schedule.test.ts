import { describe, expect, it } from 'vitest';
import { DEFAULT_SCHEDULE, occurrenceFor } from '../../src/modules/reminders/schedule.js';

const due = '2026-11-20';
const on = (today: string, side: 'RECEIVABLE' | 'PAYABLE' = 'RECEIVABLE', s = DEFAULT_SCHEDULE) =>
  occurrenceFor(side, due, today, s);

describe('customer reminder schedule (3 before, on the day, 3 after, then every 7)', () => {
  it.each([
    ['2026-11-16', null],
    ['2026-11-17', { kind: 'UPCOMING', scheduledOn: '2026-11-17' }],
    ['2026-11-19', { kind: 'UPCOMING', scheduledOn: '2026-11-17' }],
    ['2026-11-20', { kind: 'DUE_TODAY', scheduledOn: '2026-11-20' }],
    ['2026-11-22', { kind: 'DUE_TODAY', scheduledOn: '2026-11-20' }],
    ['2026-11-23', { kind: 'OVERDUE', scheduledOn: '2026-11-23' }],
    ['2026-11-29', { kind: 'OVERDUE', scheduledOn: '2026-11-23' }],
    ['2026-11-30', { kind: 'OVERDUE', scheduledOn: '2026-11-30' }],
    ['2026-12-21', { kind: 'LONG_OVERDUE', scheduledOn: '2026-12-21' }], // 31 days late
    ['2026-12-20', { kind: 'OVERDUE', scheduledOn: '2026-12-14' }],
  ])('on %s', (today, expected) => {
    expect(on(today)).toEqual(expected);
  });

  it('is configurable', () => {
    const s = {
      ...DEFAULT_SCHEDULE,
      reminderDaysBefore: 0,
      reminderDaysAfter: 1,
      reminderRepeatDays: 2,
    };
    expect(on('2026-11-19', 'RECEIVABLE', s)).toBeNull();
    expect(on('2026-11-20', 'RECEIVABLE', s)).toEqual({
      kind: 'DUE_TODAY',
      scheduledOn: '2026-11-20',
    });
    expect(on('2026-11-21', 'RECEIVABLE', s)).toEqual({
      kind: 'OVERDUE',
      scheduledOn: '2026-11-21',
    });
    expect(on('2026-11-24', 'RECEIVABLE', s)).toEqual({
      kind: 'OVERDUE',
      scheduledOn: '2026-11-23',
    });
  });

  it('crosses month and year ends', () => {
    expect(occurrenceFor('RECEIVABLE', '2027-01-01', '2026-12-29', DEFAULT_SCHEDULE)).toEqual({
      kind: 'UPCOMING',
      scheduledOn: '2026-12-29',
    });
  });
});

describe('supplier schedule', () => {
  it('reminds before and on the due date, then every repeat-days', () => {
    expect(on('2026-11-16', 'PAYABLE')).toBeNull();
    expect(on('2026-11-17', 'PAYABLE')).toEqual({ kind: 'UPCOMING', scheduledOn: '2026-11-17' });
    expect(on('2026-11-26', 'PAYABLE')).toEqual({ kind: 'DUE_TODAY', scheduledOn: '2026-11-20' });
    expect(on('2026-11-27', 'PAYABLE')).toEqual({ kind: 'OVERDUE', scheduledOn: '2026-11-27' });
  });
});
