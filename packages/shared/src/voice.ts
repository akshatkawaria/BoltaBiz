import { z } from 'zod';
import { amountSchema, idSchema, nameSchema, PAYMENT_MODES, quantitySchema } from './inputs.js';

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
  /**
   * Where the goods of this line were split between godowns, e.g. "3 bori G2 mein, 2 bori G1
   * mein" → [{quantity:"3",godown:"G2"},{quantity:"2",godown:"G1"}]. `quantity` stays the line
   * total, so the split can be checked. Null when everything goes to one godown.
   */
  allocations: z
    .array(z.object({ quantity: spokenNumber, godown: mention }))
    .max(10)
    .nullable()
    .default(null),
});
export type AiLine = z.infer<typeof aiLineSchema>;

export const aiExtractionSchema = z.object({
  intent: z.enum(AI_INTENTS),
  /** Customer or supplier as spoken, e.g. "Sharma ji". */
  party: mention,
  lines: z.array(aiLineSchema).max(20),
  /** Bill total if stated ("total 25000"). */
  totalAmount: spokenNumber,
  /** For something that already happened on an earlier day: "kal" = "1", "parson" = "2". */
  daysAgo: z
    .string()
    .regex(/^\d{1,3}$/)
    .nullable()
    .default(null),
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

/** One business operation inside a dictated command (a purchase, a sale, a payment, …). */
export const aiOperationSchema = aiExtractionSchema.omit({ unclear: true });
export type AiOperation = z.infer<typeof aiOperationSchema>;

/** Business questions the user may ask along with (or instead of) entries. */
/**
 * PROFIT: "kitna profit hua". BALANCE: "Sharma ka kitna udhaar hai" (a party, or everyone).
 * STOCK: "G1 mein kitna chana hai" (no counted numbers; a physical count is STOCK_COUNT).
 */
export const AI_QUESTIONS = ['NONE', 'PROFIT', 'BALANCE', 'STOCK'] as const;

/**
 * What the AI returns: every operation in the order spoken, plus any question asked
 * ("kitna profit hua?"). Still words only: no IDs, no calculations.
 */
export const aiPlanSchema = z.object({
  /** Up to 20 as heard; a plan holds at most 10 (the user is asked to split longer ones). */
  operations: z.array(aiOperationSchema).max(20),
  question: z.enum(AI_QUESTIONS),
  /** What a BALANCE or STOCK question is about, as spoken. */
  about: z
    .object({
      party: mention,
      item: mention,
      godown: mention,
      /** PROFIT for an earlier day: "kal" = "1". */
      daysAgo: z
        .string()
        .regex(/^\d{1,3}$/)
        .nullable()
        .default(null),
      /** PROFIT over a range instead of one day. */
      period: z.enum(['DAY', 'WEEK', 'MONTH']).nullable().default(null),
    })
    .nullable()
    .default(null),
  unclear: z.array(z.string().max(160)).max(10),
});
export type AiPlan = z.infer<typeof aiPlanSchema>;

/** A single extraction (the earlier format) as a one-operation plan. */
export function toAiPlan(x: AiPlan | AiExtraction): AiPlan {
  if ('operations' in x) return x;
  const { unclear, ...operation } = x;
  return {
    operations: operation.intent === 'UNKNOWN' ? [] : [operation],
    question: 'NONE',
    about: null,
    unclear,
  };
}

/** User answers to clarification questions. Every ID is re-checked against the business. */
export const voiceAnswersSchema = z.object({
  partyId: idSchema.optional(),
  /** Create the proposed new party instead of choosing an existing one. */
  newParty: z.literal(true).optional(),
  /** Correct the proposed new party's name. */
  newPartyName: nameSchema.optional(),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  paymentAmount: amountSchema.optional(),
  /** When it happened, in days before today (India time): "0" = today. */
  daysAgo: z
    .string()
    .regex(/^\d{1,3}$/)
    .optional(),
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
        /** Base units (kg) in one package of this line: "ek bori chawal 50 kilo ki". */
        unitSize: z
          .string()
          .trim()
          .regex(/^\d{1,6}(\.\d{1,3})?$/, 'A package weight like 50 or 37.5')
          .optional(),
        /** Where the rest goes when a godown split is short of the quantity. */
        remainderGodownId: idSchema.optional(),
        /** Godown per allocation, by allocation index. */
        allocations: z
          .array(z.object({ godownId: idSchema.optional() }))
          .max(10)
          .optional(),
      }),
    )
    .max(20)
    .optional(),
});
export type VoiceAnswers = z.input<typeof voiceAnswersSchema>;

/** Answers for a multi-operation command, by operation index. */
export const voicePlanAnswersSchema = z.object({
  operations: z.array(voiceAnswersSchema).max(10),
});
export type VoicePlanAnswers = z.input<typeof voicePlanAnswersSchema>;

export const voiceInterpretRequestSchema = z.object({
  /** Exactly what Wispr Flow (or the keyboard) put in the text box. */
  /** A whole day's dictation can be long; a plan still holds at most 10 steps. */
  text: z
    .string()
    .trim()
    .min(2, 'Say or type a command')
    .max(2000, 'Too long: say it in parts (up to 2,000 characters)'),
  /** Re-use a previous extraction when answering clarifications, so the AI is not called again. */
  extraction: z.union([aiPlanSchema, aiExtractionSchema]).optional(),
  /** Per-operation answers; the single-operation form applies to the first operation. */
  answers: z.union([voicePlanAnswersSchema, voiceAnswersSchema]).optional(),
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
  'allocation',
  'date',
  /** The weight of one package ("ek bori chawal kitne kilo ki hai?"). */
  'unitSize',
] as const;
export type ClarificationField = (typeof CLARIFICATION_FIELDS)[number];

export const CLARIFICATION_REASONS = [
  'MISSING',
  'AMBIGUOUS',
  'NOT_FOUND',
  'NOT_CONFIGURED',
  'NOT_EXACT',
  /** The name only matches a party with another role (e.g. a customer named in a purchase). */
  'OTHER_ROLE',
  /** Allocations do not add up to the line quantity. */
  'MISMATCH',
  /** The name chosen for a new party is already used by another party. */
  'NAME_TAKEN',
  /** A date further back than voice entries may be dated. */
  'TOO_OLD',
] as const;

export { NEW_PARTY_OPTION } from './constants.js';
export type ClarificationReason = (typeof CLARIFICATION_REASONS)[number];
