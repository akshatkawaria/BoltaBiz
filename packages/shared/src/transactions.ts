import { z } from 'zod';
import { amountSchema, idSchema, paymentModeSchema, quantitySchema } from './inputs.js';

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
});

const paymentSchema = z.object({ amount: amountSchema, mode: paymentModeSchema });

export const purchaseInputSchema = z.object({
  type: z.literal('PURCHASE'),
  partyId: idSchema.optional(),
  lines: z.array(tradeLineSchema).min(1).max(50),
  /** Amount paid now. Omitted means fully on credit. */
  payment: paymentSchema.optional(),
  ...common,
});

export const saleInputSchema = z.object({
  type: z.literal('SALE'),
  partyId: idSchema.optional(),
  lines: z.array(tradeLineSchema).min(1).max(50),
  payment: paymentSchema.optional(),
  negativeStockOverride: negativeStockOverrideSchema.optional(),
  ...common,
});

export const paymentInInputSchema = z.object({
  type: z.literal('PAYMENT_IN'),
  partyId: idSchema,
  amount: amountSchema,
  mode: paymentModeSchema,
  ...common,
});

export const paymentOutInputSchema = z.object({
  type: z.literal('PAYMENT_OUT'),
  partyId: idSchema,
  amount: amountSchema,
  mode: paymentModeSchema,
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
