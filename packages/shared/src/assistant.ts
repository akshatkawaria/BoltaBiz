import { z } from 'zod';

/**
 * The conversational assistant's tools. The model may only REQUEST these; every call is
 * validated here and runs as the signed-in user, inside their business, through the same
 * services as the rest of the app. Confirming and cancelling are handled by the browser, which
 * holds the signed preview and posts it only on the user's explicit yes.
 */
export const SERVER_TOOLS = [
  'prepare_transactions',
  'get_stock',
  'get_party_balance',
  'get_business_summary',
  'get_recent_transactions',
  'save_package_size',
] as const;
export const CLIENT_TOOLS = ['confirm_transactions', 'cancel_transactions'] as const;
export type ServerTool = (typeof SERVER_TOOLS)[number];
export type ClientTool = (typeof CLIENT_TOOLS)[number];

const name = z.string().trim().min(1).max(120);
const optionalName = name.nullish().transform((v) => v ?? null);

export const assistantToolArgs = {
  /** The whole current plan, as JSON in the extraction format; `heard` is added by the browser. */
  prepare_transactions: z.object({
    plan_json: z.string().min(2).max(20_000),
    heard: z.string().max(2000).optional(),
  }),
  get_stock: z.object({ item: optionalName, godown: optionalName }),
  get_party_balance: z.object({ party: optionalName }),
  get_business_summary: z.object({
    kind: z.enum(['SALES', 'PURCHASES', 'PROFIT']),
    daysAgo: z.coerce.number().int().min(0).max(366).nullish(),
    period: z.enum(['DAY', 'WEEK', 'MONTH']).nullish(),
    item: optionalName,
  }),
  get_recent_transactions: z.object({
    type: z.enum(['SALE', 'PURCHASE', 'PAYMENT_IN', 'PAYMENT_OUT', 'STOCK_TRANSFER']).nullish(),
    party: optionalName,
    limit: z.coerce.number().int().min(1).max(10).nullish(),
  }),
  /** Owner only, and only after the owner says yes: "1 bori Chawal = 50 kg" as the default. */
  save_package_size: z.object({
    item: name,
    unit: name,
    kg: z
      .string()
      .trim()
      .regex(/^\d{1,6}(\.\d{1,3})?$/, 'kg like 50 or 37.5'),
  }),
} satisfies Record<ServerTool, z.ZodType>;

export type AssistantToolArgs<T extends ServerTool> = z.input<(typeof assistantToolArgs)[T]>;

/** What the browser may ask for when opening a voice session. */
export const assistantSessionRequestSchema = z.object({
  /** Continue a dropped session (the handle Gemini sent last). */
  resumeHandle: z.string().trim().min(1).max(2048).optional(),
  /** Hindi or English captions / first greeting. */
  lang: z.enum(['hi', 'en']).default('hi'),
});
export type AssistantSessionRequest = z.input<typeof assistantSessionRequestSchema>;

// ───────────── Text chat assistant (Wispr Flow types the owner's words) ─────────────

const conversationId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid conversation');

/** One message to the assistant: typed or dictated text, or a tapped answer chip. */
export const assistantChatRequestSchema = z.object({
  conversationId: conversationId.optional(),
  text: z.string().trim().min(1, 'Say or type something').max(2000),
  /** The app's display language: decides only when the first message does not say. */
  uiLang: z.enum(['hi', 'en']).optional(),
  /** A tapped chip answers the current question exactly. */
  chip: z
    .object({ questionKey: z.string().min(1).max(200), optionId: z.string().min(1).max(200) })
    .optional(),
});
export type AssistantChatRequest = z.input<typeof assistantChatRequestSchema>;

/** Records the pending preview — only this exact, current plan. */
export const assistantConfirmRequestSchema = z.object({
  conversationId,
  planId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid plan'),
});

export const assistantCancelRequestSchema = z.object({ conversationId });
