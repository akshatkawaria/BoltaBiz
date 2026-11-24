import { Prisma } from '../generated/prisma/client.js';

/**
 * Decimal arithmetic for all quantities and money. Never use JS numbers for these.
 * Prisma's Decimal (decimal.js) with 40 significant digits and half-up rounding, the
 * convention for Indian commercial rounding.
 */
export const Dec = Prisma.Decimal.clone({ precision: 40, rounding: Prisma.Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof Dec>;

/** Prisma's Decimal and our clone share one type, so values read from the DB are accepted too. */
export type DecimalLike = Dec | string | number;

export const QUANTITY_DP = 3;
export const MONEY_DP = 2;

export function dec(value: DecimalLike): Dec {
  return new Dec(typeof value === 'object' ? value.toString() : value);
}

export const ZERO = new Dec(0);

/** Round a quantity to the database scale (3 dp). */
export function roundQty(value: Dec): Dec {
  return value.toDecimalPlaces(QUANTITY_DP, Dec.ROUND_HALF_UP);
}

/** Round money to paise (2 dp). */
export function roundMoney(value: Dec): Dec {
  return value.toDecimalPlaces(MONEY_DP, Dec.ROUND_HALF_UP);
}

/** Fixed-scale strings for writing to Decimal columns. */
export const qtyString = (value: Dec): string => roundQty(value).toFixed(QUANTITY_DP);
export const moneyString = (value: Dec): string => roundMoney(value).toFixed(MONEY_DP);

export function sum(values: Iterable<Dec>): Dec {
  let total = ZERO;
  for (const value of values) total = total.plus(value);
  return total;
}
