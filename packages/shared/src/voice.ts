import { z } from 'zod';
import { amountSchema, idSchema, PAYMENT_MODES, quantitySchema } from './inputs.js';

/**
 * What the AI is allowed to return: the words the user said, structured. No IDs, no
 * calculations. Numbers are digit strings ("50", "2.5") so they never pass through floats.
 * Anything not said must be null; the server asks the user instead of guessing.
 */
const spokenNumber = z
  .string()
  .regex(/^\d{1,11}(\.\d{1,3})?$/, 'Must be digits, e.g. "50" or "2.5"')
  .nullable();
const mention = z.string().trim().max(80).nullable();

export const AI_INTENTS = [
  'PURCHASE',
  'SALE',
  'PAYMENT_IN',
  'PAYMENT_OUT',
  'STOCK_TRANSFER',
  'STOCK_COUNT',
  'UNKNOWN',
] as const;

export const aiLineSchema = z.object({
  /** Product as spoken, e.g. "chana", "arhar dal". */
  item: mention,
  quantity: spokenNumber,
  /** Unit as spoken, e.g. "bori", "kilo", "quintal". */
  unit: mention,
  /** Bag size if stated, e.g. "har bori 50 kilo" → { quantity: "50", unit: "kilo" }. */
  unitSize: z.object({ quantity: spokenNumber, unit: mention }).nullable(),
  /** Price as spoken and the unit it is quoted in ("4200 rupaye quintal"). */
  rate: spokenNumber,
  rateUnit: mention,
  /** Amount for this line if stated explicitly. */
  amount: spokenNumber,
  /** Godown as spoken. For transfers and counts this is the source / counted godown. */
  godown: mention,
  /** Transfers only: destination godown as spoken. */
  toGodown: mention,
});
export type AiLine = z.infer<typeof aiLineSchema>;

export const aiExtractionSchema = z.object({
  intent: z.enum(AI_INTENTS),
  /** Customer or supplier as spoken, e.g. "Sharma ji". */
  party: mention,
  lines: z.array(aiLineSchema).max(20),
  /** Bill total if stated ("total 25000"). */
  totalAmount: spokenNumber,
  payment: z.object({
    /**
     * NOT_MENTIONED: nothing said about payment. FULL: paid in full. NONE: all on credit (udhaar).
     * PARTIAL: an amount was paid now. For PAYMENT_IN / PAYMENT_OUT use FULL with the amount.
     */
    status: z.enum(['NOT_MENTIONED', 'FULL', 'PARTIAL', 'NONE']),
    amount: spokenNumber,
    mode: z.enum(PAYMENT_MODES).nullable(),
  }),
  /** Short notes on anything the AI could not understand. Shown to the user, never acted on. */
  unclear: z.array(z.string().max(160)).max(10),
});
export type AiExtraction = z.infer<typeof aiExtractionSchema>;

/** User answers to clarification questions. Every ID is re-checked against the business. */
export const voiceAnswersSchema = z.object({
  partyId: idSchema.optional(),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  paymentAmount: amountSchema.optional(),
  lines: z
    .array(
      z.object({
        itemId: idSchema.optional(),
        godownId: idSchema.optional(),
        toGodownId: idSchema.optional(),
        unitId: idSchema.optional(),
        quantity: quantitySchema.optional(),
        rate: amountSchema.optional(),
        rateUnitId: idSchema.optional(),
      }),
    )
    .max(20)
    .optional(),
});
export type VoiceAnswers = z.input<typeof voiceAnswersSchema>;

export const voiceInterpretRequestSchema = z.object({
  /** Exactly what Wispr Flow (or the keyboard) put in the text box. */
  text: z.string().trim().min(2, 'Say or type a command').max(600),
  /** Re-use a previous extraction when answering clarifications, so the AI is not called again. */
  extraction: aiExtractionSchema.optional(),
  answers: voiceAnswersSchema.optional(),
  /** Defaults from the screen the user is on, e.g. the godown being audited. */
  context: z.object({ godownId: idSchema.optional() }).optional(),
});
export type VoiceInterpretRequest = z.input<typeof voiceInterpretRequestSchema>;

export const CLARIFICATION_FIELDS = [
  'intent',
  'party',
  'item',
  'quantity',
  'unit',
  'rate',
  'godown',
  'toGodown',
  'paymentMode',
  'paymentAmount',
] as const;
export type ClarificationField = (typeof CLARIFICATION_FIELDS)[number];

export const CLARIFICATION_REASONS = [
  'MISSING',
  'AMBIGUOUS',
  'NOT_FOUND',
  'NOT_CONFIGURED',
  'NOT_EXACT',
] as const;
export type ClarificationReason = (typeof CLARIFICATION_REASONS)[number];
