import { describe, expect, it } from 'vitest';
import {
  addDays,
  ageingBucket,
  daysBetween,
  localDate,
  resolveDueDate,
} from '../../src/domain/businessDate.js';

describe('business dates', () => {
  it('uses the business time zone, not UTC: 23:00 UTC is already the next day in India', () => {
    const late = new Date('2026-11-28T19:00:00Z'); // 00:30 on the 29th in India
    expect(localDate(late, 'Asia/Kolkata')).toBe('2026-11-29');
    expect(localDate(late, 'UTC')).toBe('2026-11-28');
    expect(localDate(late, 'Not/AZone')).toBe('2026-11-29'); // falls back to Asia/Kolkata
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-25', 15)).toBe('2027-01-09');
    expect(addDays('2028-02-20', 10)).toBe('2028-03-01'); // leap year
    expect(daysBetween('2026-12-25', '2027-01-09')).toBe(15);
  });
});

describe('ageing on exact boundaries', () => {
  const due = '2026-11-01';
  it.each([
    ['2026-10-31', 'NOT_DUE'],
    ['2026-11-01', 'NOT_DUE'], // due today is not overdue yet
    ['2026-11-02', 'DAYS_1_7'],
    ['2026-11-08', 'DAYS_1_7'],
    ['2026-11-09', 'DAYS_8_15'],
    ['2026-11-16', 'DAYS_8_15'],
    ['2026-11-17', 'DAYS_16_30'],
    ['2026-12-01', 'DAYS_16_30'],
    ['2026-12-02', 'DAYS_31_60'],
    ['2026-12-31', 'DAYS_31_60'],
    ['2027-01-01', 'DAYS_60_PLUS'],
  ])('today %s → %s', (today, bucket) => expect(ageingBucket(due, today)).toBe(bucket));

  it('without a due date the bill is "due date not set"', () => {
    expect(ageingBucket(null, '2026-11-29')).toBe('NO_DUE_DATE');
  });
});

describe('due date priority: bill > party > business', () => {
  const billDate = '2026-11-29';
  it('a date on the bill wins over every term', () => {
    expect(
      resolveDueDate({
        billDate,
        dueDate: '2026-12-31',
        billTermDays: 7,
        partyTermDays: 15,
        businessTermDays: 30,
      }),
    ).toEqual({ dueDate: '2026-12-31', termDays: null });
  });
  it('then the bill term, the party term, the business default', () => {
    expect(
      resolveDueDate({ billDate, billTermDays: 0, partyTermDays: 15, businessTermDays: 30 }),
    ).toEqual({ dueDate: billDate, termDays: 0 });
    expect(resolveDueDate({ billDate, partyTermDays: 15, businessTermDays: 30 })).toEqual({
      dueDate: '2026-12-14',
      termDays: 15,
    });
    expect(resolveDueDate({ billDate, partyTermDays: null, businessTermDays: 30 })).toEqual({
      dueDate: '2026-12-29',
      termDays: 30,
    });
  });
  it('with none of them there is no due date — never an invented one', () => {
    expect(resolveDueDate({ billDate, partyTermDays: null, businessTermDays: null })).toEqual({
      dueDate: null,
      termDays: null,
    });
  });
});
