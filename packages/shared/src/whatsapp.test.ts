import { describe, expect, it } from 'vitest';
import {
  buildReminderMessage,
  formatCalendarDate,
  formatRupees,
  normalizeIndianMobile,
  whatsappLink,
} from './whatsapp.js';

describe('normalizeIndianMobile', () => {
  it.each([
    ['9876500003', '919876500003'],
    ['98765 00003', '919876500003'],
    ['+91 98765-00003', '919876500003'],
    ['919876500003', '919876500003'],
    ['09876500003', '919876500003'],
    ['(+91) 6123456789', '916123456789'],
  ])('accepts %s', (raw, wa) => {
    expect(normalizeIndianMobile(raw)).toMatchObject({ ok: true, waNumber: wa });
  });

  it.each([
    ['', 'MISSING'],
    [null, 'MISSING'],
    ['12345', 'INVALID'],
    ['5876500003', 'INVALID'], // not a mobile series
    ['+1 415 555 0100', 'INVALID'], // other country: not guessed
    ['011-2345-6789', 'INVALID'], // landline
    ['98765abc03', 'INVALID'],
    ['9198765000031', 'INVALID'],
  ])('rejects %s', (raw, reason) => {
    expect(normalizeIndianMobile(raw)).toEqual({ ok: false, reason });
  });

  it('formats for display', () => {
    expect(normalizeIndianMobile('9876500003')).toMatchObject({ display: '+91 98765 00003' });
  });
});

describe('formatting', () => {
  it('groups rupees the Indian way', () => {
    expect(formatRupees('2200.00')).toBe('₹2,200');
    expect(formatRupees('1234567.50')).toBe('₹12,34,567.50');
    expect(formatRupees('999')).toBe('₹999');
    expect(formatRupees('0.5')).toBe('₹0.50');
  });

  it('writes dates in Hindi and English', () => {
    expect(formatCalendarDate('2026-11-26', 'en')).toBe('26 Nov 2026');
    expect(formatCalendarDate('2026-11-26', 'hi')).toBe('26 नवंबर 2026');
  });

  it('builds the official click-to-chat link with the text encoded', () => {
    expect(whatsappLink('919876500003', 'Namaste ji, ₹2,200 & more')).toBe(
      'https://wa.me/919876500003?text=Namaste%20ji%2C%20%E2%82%B92%2C200%20%26%20more',
    );
  });
});

describe('buildReminderMessage', () => {
  const base = { businessName: 'Annapurna Grain Traders', partyName: 'Verma Provision Store' };

  it('one bill, English: business, customer, bill, amount, due date, polite', () => {
    const text = buildReminderMessage({
      ...base,
      lang: 'en',
      bills: [{ voucherNo: 13, outstanding: '2200.00', dueDate: '2026-11-26' }],
      totalOutstanding: '2200.00',
    });
    expect(text).toContain('Namaste Verma Provision Store ji');
    expect(text).toContain('Annapurna Grain Traders');
    expect(text).toContain('₹2,200 is pending on bill #13 (due on 26 Nov 2026)');
    expect(text).toContain('If you have already paid, please ignore this message.');
    expect(text).not.toMatch(/overdue|legal|penalty/i);
  });

  it('several bills, Hindi, with a missing due date and the total', () => {
    const text = buildReminderMessage({
      ...base,
      lang: 'hi',
      bills: [
        { voucherNo: 13, outstanding: '2200.00', dueDate: '2026-11-26' },
        { voucherNo: 9, outstanding: '500.00', dueDate: null },
      ],
      totalOutstanding: '2700.00',
    });
    expect(text).toContain('नमस्ते Verma Provision Store जी');
    expect(text).toContain('आपका कुल बाकी ₹2,700 है:');
    expect(text).toContain('• बिल #13: ₹2,200 (देय तारीख: 26 नवंबर 2026)');
    expect(text).toContain('• बिल #9: ₹500 (देय तारीख तय नहीं)');
    expect(text).toContain('धन्यवाद');
  });

  it('mentions the total when it differs from the bill (e.g. an advance)', () => {
    const text = buildReminderMessage({
      ...base,
      lang: 'en',
      bills: [{ voucherNo: 13, outstanding: '2200.00', dueDate: null }],
      totalOutstanding: '1700.00',
    });
    expect(text).toContain('Your total pending amount is ₹1,700.');
  });
});
