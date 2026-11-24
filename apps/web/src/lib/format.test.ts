import { describe, expect, it } from 'vitest';
import { abs, formatMoney, formatQty, isNegative } from './format';

describe('formatMoney', () => {
  it('uses Indian grouping and hides zero paise', () => {
    expect(formatMoney('105000.00')).toBe('₹1,05,000');
    expect(formatMoney('12345678.50')).toBe('₹1,23,45,678.50');
    expect(formatMoney('999.00')).toBe('₹999');
    expect(formatMoney('0.00')).toBe('₹0');
  });

  it('marks negatives and handles empty input', () => {
    expect(formatMoney('-117000.00')).toBe('−₹1,17,000');
    expect(formatMoney('-0.00')).toBe('₹0');
    expect(formatMoney(null)).toBe('—');
  });

  it('never rounds through floating point', () => {
    expect(formatMoney('0.10')).toBe('₹0.10');
    expect(formatMoney('99999999999.99')).toBe('₹99,99,99,99,999.99');
  });
});

describe('formatQty', () => {
  it('trims trailing zeros and groups', () => {
    expect(formatQty('2500.000')).toBe('2,500');
    expect(formatQty('12.500')).toBe('12.5');
    expect(formatQty('-80.000')).toBe('−80');
    expect(formatQty('0.000')).toBe('0');
  });
});

describe('helpers', () => {
  it('detects negatives and strips the sign', () => {
    expect(isNegative('-5.00')).toBe(true);
    expect(isNegative('-0.00')).toBe(false);
    expect(isNegative('5.00')).toBe(false);
    expect(abs('-5.00')).toBe('5.00');
  });
});
