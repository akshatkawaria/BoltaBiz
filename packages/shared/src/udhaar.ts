import { z } from 'zod';
import { calendarDateSchema, paymentTermDaysSchema, allocationsSchema } from './transactions.js';
import { idSchema } from './inputs.js';

/** Udhaar: receivables (customers owe us) and payables (we owe suppliers). */
export const UDHAAR_SIDES = ['RECEIVABLE', 'PAYABLE'] as const;
export type UdhaarSide = (typeof UDHAAR_SIDES)[number];

/** Ageing buckets, on what is still unpaid on each bill. */
export const AGEING_BUCKETS = [
  'NOT_DUE',
  'DAYS_1_7',
  'DAYS_8_15',
  'DAYS_16_30',
  'DAYS_31_60',
  'DAYS_60_PLUS',
  'NO_DUE_DATE',
] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

/** Owner settings: time zone and the default credit term (null: bills get no due date). */
export const udhaarSettingsSchema = z
  .object({
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, 'Unknown time zone')
      .optional(),
    defaultPaymentTermDays: paymentTermDaysSchema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const partyTermsSchema = z.object({ paymentTermDays: paymentTermDaysSchema.nullable() });

/** Set or clear a bill's due date; the change is kept in the audit trail. */
export const dueDateChangeSchema = z.object({
  dueDate: calendarDateSchema.nullable(),
  reason: z.string().trim().min(3).max(300),
});

/** Apply a payment already received/made ("on account") to open bills. */
export const applyAllocationsSchema = z.object({
  paymentId: idSchema,
  allocations: allocationsSchema.min(1),
});

export const udhaarListSchema = z.object({
  side: z.enum(UDHAAR_SIDES).default('RECEIVABLE'),
  q: z.string().trim().max(60).optional(),
  bucket: z.enum(AGEING_BUCKETS).optional(),
  partyId: idSchema.optional(),
  sort: z.enum(['outstanding', 'overdue', 'oldest', 'name', 'due']).default('outstanding'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
