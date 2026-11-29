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

// ───────────── Internal reminders and follow-ups (Phase 3) ─────────────

export const REMINDER_KINDS = [
  'UPCOMING',
  'DUE_TODAY',
  'OVERDUE',
  'LONG_OVERDUE',
  'PROMISE_MISSED',
] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export const FOLLOW_UP_ACTIONS = [
  'CONTACTED',
  'PROMISED',
  'PAYMENT_RECEIVED',
  'NO_RESPONSE',
  'FOLLOW_UP_LATER',
  'SNOOZED',
  'WHATSAPP_PREPARED',
  'WHATSAPP_OPENED',
] as const;
export type FollowUpAction = (typeof FOLLOW_UP_ACTIONS)[number];

export const CONTACT_CHANNELS = ['CALL', 'VISIT', 'WHATSAPP', 'SMS', 'OTHER'] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

/** Owner: when internal reminders come up. */
export const reminderSettingsSchema = z
  .object({
    remindersEnabled: z.boolean().optional(),
    reminderDaysBefore: z.number().int().min(0).max(60).optional(),
    reminderDaysAfter: z.number().int().min(0).max(60).optional(),
    reminderRepeatDays: z.number().int().min(1).max(90).optional(),
    longOverdueDays: z.number().int().min(1).max(365).optional(),
    supplierDaysBefore: z.number().int().min(0).max(60).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

const moneyAmount = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount like 500 or 500.50')
  .refine((v) => Number(v) > 0, 'Amount must be more than zero');

/**
 * Something done about udhaar. Only owner actions are offered in the UI; WHATSAPP_* are recorded
 * by the WhatsApp preparation flow, never as "sent" or "delivered".
 */
export const followUpSchema = z
  .object({
    partyId: idSchema,
    side: z.enum(UDHAAR_SIDES).default('RECEIVABLE'),
    billId: idSchema.optional(),
    reminderId: idSchema.optional(),
    action: z.enum(['CONTACTED', 'PROMISED', 'PAYMENT_RECEIVED', 'NO_RESPONSE', 'FOLLOW_UP_LATER']),
    channel: z.enum(CONTACT_CHANNELS).optional(),
    promisedDate: calendarDateSchema.optional(),
    promisedAmount: moneyAmount.optional(),
    followUpOn: calendarDateSchema.optional(),
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'PROMISED' && !v.promisedDate)
      ctx.addIssue({ code: 'custom', path: ['promisedDate'], message: 'When will they pay?' });
    if (v.action === 'FOLLOW_UP_LATER' && !v.followUpOn)
      ctx.addIssue({ code: 'custom', path: ['followUpOn'], message: 'When to follow up?' });
  });
export type FollowUpInput = z.input<typeof followUpSchema>;

export const snoozeSchema = z.object({
  until: calendarDateSchema,
  note: z.string().trim().max(300).optional(),
});
