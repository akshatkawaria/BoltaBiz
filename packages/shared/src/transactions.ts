import { z } from 'zod';
import {
  amountSchema,
  factorSchema,
  idSchema,
  nameSchema,
  paymentModeSchema,
  PARTY_TYPES,
  quantitySchema,
} from './inputs.js';

const common = {
  occurredAt: z.coerce.date().optional(),
  notes: z.string().trim().max(500).optional(),
  /** Supplied by the client so a retried confirmation never posts twice. */
  idempotencyKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{8,100}$/)
    .optional(),
};

/** A calendar date in the business's own time zone, e.g. "2026-12-15". */
export const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date as YYYY-MM-DD')
  .refine(
    (d) =>
      !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
      new Date(`${d}T00:00:00Z`).toISOString().startsWith(d),
    'Not a real date',
  );

/** Credit terms: immediately (0), 7, 15, 30 days, or any custom number of days up to a year. */
export const paymentTermDaysSchema = z.number().int().min(0).max(365);

/**
 * When the unpaid part of a bill is due: a date, or a term in days from the bill date. Without
 * either, the party's term and then the business default apply; with none, no due date.
 */
const creditTerms = {
  dueDate: calendarDateSchema.optional(),
  paymentTermDays: paymentTermDaysSchema.optional(),
};

/** What a payment pays: parts of open bills of the same party (the rest is an advance). */
export const allocationsSchema = z
  .array(z.object({ billId: idSchema, amount: amountSchema }))
  .max(50)
  .refine((a) => new Set(a.map((x) => x.billId)).size === a.length, 'A bill appears twice');

/** Only an OWNER may let stock go below zero, and must say why. */
const negativeStockOverrideSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason for the override').max(300),
});

const tradeLineSchema = z.object({
  itemId: idSchema,
  /** Purchase: where the goods arrive. Sale: where they leave from. */
  godownId: idSchema,
  quantity: quantitySchema,
  unitId: idSchema,
  rate: amountSchema,
  /** Unit the rate is quoted in (₹ per bori, ₹ per kg). Defaults to `unitId`. */
  rateUnitId: idSchema.optional(),
  /**
   * Base units in ONE `unitId` for this line, when these bags differ from the product's usual
   * size ("har bori 20 kg" while a bori of chana is normally 40 kg). Applies to the quantity
   * and to a rate quoted per the same unit.
   */
  unitSize: factorSchema.optional(),
});

const paymentSchema = z.object({ amount: amountSchema, mode: paymentModeSchema });

export const purchaseInputSchema = z.object({
  type: z.literal('PURCHASE'),
  partyId: idSchema.optional(),
  lines: z.array(tradeLineSchema).min(1).max(50),
  /** Amount paid now. Omitted means fully on credit. */
  payment: paymentSchema.optional(),
  ...creditTerms,
  ...common,
});

export const saleInputSchema = z.object({
  type: z.literal('SALE'),
  partyId: idSchema.optional(),
  lines: z.array(tradeLineSchema).min(1).max(50),
  payment: paymentSchema.optional(),
  negativeStockOverride: negativeStockOverrideSchema.optional(),
  ...creditTerms,
  ...common,
});

export const paymentInInputSchema = z.object({
  type: z.literal('PAYMENT_IN'),
  partyId: idSchema,
  amount: amountSchema,
  mode: paymentModeSchema,
  /** Bills this payment settles (customer's receivable bills). */
  allocations: allocationsSchema.optional(),
  ...common,
});

export const paymentOutInputSchema = z.object({
  type: z.literal('PAYMENT_OUT'),
  partyId: idSchema,
  amount: amountSchema,
  mode: paymentModeSchema,
  /** Bills this payment settles (supplier's payable bills). */
  allocations: allocationsSchema.optional(),
  ...common,
});

export const stockTransferInputSchema = z.object({
  type: z.literal('STOCK_TRANSFER'),
  lines: z
    .array(
      z
        .object({
          itemId: idSchema,
          fromGodownId: idSchema,
          toGodownId: idSchema,
          quantity: quantitySchema,
          unitId: idSchema,
          /** As for trade lines: base units in one `unitId` for these particular bags. */
          unitSize: factorSchema.optional(),
        })
        .refine((line) => line.fromGodownId !== line.toGodownId, {
          message: 'Source and destination godown must differ',
          path: ['toGodownId'],
        }),
    )
    .min(1)
    .max(50),
  negativeStockOverride: negativeStockOverrideSchema.optional(),
  ...common,
});

export const openingStockInputSchema = z.object({
  type: z.literal('OPENING_STOCK'),
  lines: z
    .array(
      z.object({
        itemId: idSchema,
        godownId: idSchema,
        quantity: quantitySchema,
        unitId: idSchema,
      }),
    )
    .min(1)
    .max(200),
  ...common,
});

export const openingBalanceInputSchema = z.object({
  type: z.literal('OPENING_BALANCE'),
  partyId: idSchema,
  amount: amountSchema,
  /** RECEIVABLE: the party owes us (udhaar). PAYABLE: we owe the party. */
  direction: z.enum(['RECEIVABLE', 'PAYABLE']),
  ...common,
});

export const postTransactionInputSchema = z.discriminatedUnion('type', [
  purchaseInputSchema,
  saleInputSchema,
  paymentInInputSchema,
  paymentOutInputSchema,
  stockTransferInputSchema,
  openingStockInputSchema,
  openingBalanceInputSchema,
]);

export type PostTransactionInput = z.input<typeof postTransactionInputSchema>;
export type ParsedTransactionInput = z.output<typeof postTransactionInputSchema>;

export const voidTransactionInputSchema = z.object({
  transactionId: idSchema,
  reason: z.string().trim().min(3).max(300),
});
export type VoidTransactionInput = z.input<typeof voidTransactionInputSchema>;

// ───────────── Multi-operation plans (one dictated command → several transactions) ─────────────

/** Transaction types a plan may contain. Opening entries stay owner-only forms. */
export const PLAN_TRANSACTION_TYPES = [
  'PURCHASE',
  'SALE',
  'PAYMENT_IN',
  'PAYMENT_OUT',
  'STOCK_TRANSFER',
] as const;

/** Reference to a party that will be created when the plan is confirmed. */
export const NEW_PARTY_REF_PREFIX = 'new:';
const newPartyRef = z.string().regex(/^p\d{1,2}$/);

export const planNewPartySchema = z.object({
  ref: newPartyRef,
  name: nameSchema,
  type: z.enum(PARTY_TYPES),
  /** Spoken forms (e.g. the Devanagari name), so later commands match it. */
  aliases: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
});

export const planInputSchema = z
  .object({
    newParties: z.array(planNewPartySchema).max(10).default([]),
    /**
     * In spoken order. A `partyId` of "new:<ref>" points at `newParties`. Each operation is a
     * normal transaction input and is validated and posted exactly like one.
     */
    operations: z.array(postTransactionInputSchema).min(1).max(10),
    occurredAt: z.coerce.date().optional(),
  })
  .superRefine((plan, ctx) => {
    const refs = new Set(plan.newParties.map((p) => p.ref));
    if (refs.size !== plan.newParties.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate new party', path: ['newParties'] });
    const names = new Set(plan.newParties.map((p) => p.name.toLowerCase()));
    if (names.size !== plan.newParties.length)
      ctx.addIssue({ code: 'custom', message: 'Same new party twice', path: ['newParties'] });
    plan.operations.forEach((op, i) => {
      if (!(PLAN_TRANSACTION_TYPES as readonly string[]).includes(op.type))
        ctx.addIssue({
          code: 'custom',
          message: `${op.type} cannot be part of a plan`,
          path: ['operations', i, 'type'],
        });
      if ('idempotencyKey' in op && op.idempotencyKey)
        ctx.addIssue({
          code: 'custom',
          message: 'Send one Idempotency-Key for the whole plan',
          path: ['operations', i, 'idempotencyKey'],
        });
      const partyId = 'partyId' in op ? op.partyId : undefined;
      if (partyId?.startsWith(NEW_PARTY_REF_PREFIX)) {
        const ref = partyId.slice(NEW_PARTY_REF_PREFIX.length);
        if (!refs.has(ref))
          ctx.addIssue({
            code: 'custom',
            message: 'Unknown new party',
            path: ['operations', i, 'partyId'],
          });
      }
    });
  });

export type PlanInput = z.input<typeof planInputSchema>;
export type ParsedPlanInput = z.output<typeof planInputSchema>;

export const confirmPlanSchema = z.object({
  previewToken: z.string().min(20).max(2000),
  plan: planInputSchema,
});
