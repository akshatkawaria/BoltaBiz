import { z } from 'zod';

/**
 * Decimal inputs travel as strings so no value ever passes through a binary float.
 * Numbers are accepted for convenience and immediately converted to their string form.
 */
function decimalString(maxDecimals: number, label: string) {
  const pattern = new RegExp(`^\\d{1,11}(\\.\\d{1,${maxDecimals}})?$`);
  return z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? String(value) : value.trim()))
    .pipe(
      z
        .string()
        .regex(
          pattern,
          `${label} must be a non-negative number with at most ${maxDecimals} decimals`,
        ),
    );
}

const isZero = (value: string) => /^0+(\.0+)?$/.test(value);

/** Quantity in any unit: > 0, up to 3 decimals. */
export const quantitySchema = decimalString(3, 'Quantity').refine(
  (value) => !isZero(value),
  'Quantity must be greater than 0',
);

/** Money amount in INR: > 0, up to 2 decimals. */
export const amountSchema = decimalString(2, 'Amount').refine(
  (value) => !isZero(value),
  'Amount must be greater than 0',
);

/** Conversion factor to an item's base unit: > 0, up to 6 decimals. */
export const factorSchema = decimalString(6, 'Factor').refine(
  (value) => !isZero(value),
  'Factor must be greater than 0',
);

export const idSchema = z.string().trim().min(1).max(64);
export const nameSchema = z.string().trim().min(1).max(120);
export const aliasListSchema = z.array(z.string().trim().min(1).max(60)).max(30).default([]);

export const PAYMENT_MODES = ['CASH', 'UPI', 'BANK'] as const;
export const paymentModeSchema = z.enum(PAYMENT_MODES);
export type PaymentModeInput = z.infer<typeof paymentModeSchema>;

export const UNIT_KINDS = ['MASS', 'COUNT', 'VOLUME'] as const;
export const PARTY_TYPES = ['CUSTOMER', 'SUPPLIER', 'BOTH'] as const;
