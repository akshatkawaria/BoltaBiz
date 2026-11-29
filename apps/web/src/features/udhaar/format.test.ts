import { describe, expect, it } from 'vitest';
import { fillOldestFirst, formatDate, fromPaise, toPaise } from './format';
import type { Bill } from './types';

const bill = (
  id: string,
  outstanding: string,
  dueDate: string | null,
  occurredAt: string,
): Bill => ({
  id,
  partyId: 'p',
  type: 'SALE',
  side: 'RECEIVABLE',
  voucherNo: 1,
  occurredAt,
  billDate: occurredAt.slice(0, 10),
  dueDate,
  paymentTermDays: null,
  totalAmount: outstanding,
  credit: outstanding,
  allocated: '0.00',
  outstanding,
  status: 'UNPAID',
  bucket: null,
  daysOverdue: null,
});

describe('udhaar format helpers', () => {
  it('formats calendar dates without shifting the day', () => {
    expect(formatDate('2026-11-29', 'en')).toBe('29 Nov 2026');
    expect(formatDate(null, 'en')).toBe('');
  });

  it('converts money without floating-point drift', () => {
    expect(toPaise('0.1')).toBe(10);
    expect(fromPaise(toPaise('1234.56') + toPaise('0.44'))).toBe('1235.00');
  });

  it('fills a payment oldest-due first, bills without a due date last', () => {
    const bills = [
      bill('nodue', '500.00', null, '2026-01-01T00:00:00Z'),
      bill('late', '300.00', '2026-12-01', '2026-02-01T00:00:00Z'),
      bill('early', '200.00', '2026-11-01', '2026-03-01T00:00:00Z'),
    ];
    expect(fillOldestFirst(bills, '600')).toEqual({
      early: '200.00',
      late: '300.00',
      nodue: '100.00',
    });
    expect(fillOldestFirst(bills, '0')).toEqual({});
  });
});
