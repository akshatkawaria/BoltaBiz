import { z } from 'zod';
import { aliasListSchema, factorSchema, idSchema, nameSchema, PARTY_TYPES } from './inputs.js';
import { postTransactionInputSchema } from './transactions.js';

// ───────────── Auth ─────────────

export const demoLoginSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^[0-9]{10}$/, 'Enter a 10-digit phone number'),
  /** Optional when the user belongs to exactly one business. */
  businessId: idSchema.optional(),
});
export type DemoLoginInput = z.input<typeof demoLoginSchema>;

const phoneSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{10}$/, 'Enter a 10-digit phone number');
/** At least 8 characters; long passphrases welcome. */
export const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(128, 'Use at most 128 characters');

export const passwordLoginSchema = z.object({
  phone: phoneSchema,
  password: z.string().min(1, 'Enter your password').max(128),
  businessId: idSchema.optional(),
});
export type PasswordLoginInput = z.input<typeof passwordLoginSchema>;

export const changePasswordSchema = z.object({
  /** Required when a password is already set. */
  currentPassword: z.string().max(128).optional(),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

export const ROLES = ['OWNER', 'STAFF'] as const;

export const addMemberSchema = z.object({
  name: nameSchema,
  phone: phoneSchema,
  role: z.enum(ROLES).default('STAFF'),
  password: passwordSchema,
});
export type AddMemberInput = z.input<typeof addMemberSchema>;

export const resetMemberPasswordSchema = z.object({ password: passwordSchema });

// ───────────── Pagination ─────────────

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).max(200).optional(),
});

const isoDate = z.coerce.date();

// ───────────── Catalog updates ─────────────

export const updateGodownSchema = z
  .object({
    name: nameSchema.optional(),
    nameHi: nameSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateGodownInput = z.input<typeof updateGodownSchema>;

export const updateItemSchema = z
  .object({
    name: nameSchema.optional(),
    nameHi: nameSchema.nullable().optional(),
    category: z.string().trim().max(60).nullable().optional(),
    aliases: aliasListSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateItemInput = z.input<typeof updateItemSchema>;

/** Adds a product-specific conversion. Existing conversions are not editable (history uses them). */
/**
 * A packaging size for a product: 1 unit = factor × base unit ("1 bori Chawal = 50 kg"). A unit
 * may have several sizes; the first is the default unless `makeDefault` moves it.
 */
export const addItemUnitSchema = z.object({
  unitId: idSchema,
  factor: factorSchema,
  makeDefault: z.boolean().optional(),
});
export type AddItemUnitInput = z.input<typeof addItemUnitSchema>;

/** Make a size the default of its unit, or retire it (history keeps it; new entries do not). */
export const updateItemUnitSchema = z
  .object({ isDefault: z.literal(true).optional(), isActive: z.boolean().optional() })
  .refine((v) => v.isDefault !== undefined || v.isActive !== undefined, 'Nothing to change');
export type UpdateItemUnitInput = z.input<typeof updateItemUnitSchema>;

export const updatePartySchema = z
  .object({
    name: nameSchema.optional(),
    type: z.enum(PARTY_TYPES).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9]{10,13}$/)
      .nullable()
      .optional(),
    aliases: aliasListSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdatePartyInput = z.input<typeof updatePartySchema>;

// ───────────── List queries ─────────────

export const itemListQuerySchema = z.object({
  q: z.string().trim().max(60).optional(),
  includeInactive: z.stringbool().optional(),
});

export const partyListQuerySchema = z.object({
  q: z.string().trim().max(60).optional(),
  type: z.enum(PARTY_TYPES).optional(),
});

export const TRANSACTION_TYPES = [
  'PURCHASE',
  'SALE',
  'PAYMENT_IN',
  'PAYMENT_OUT',
  'STOCK_TRANSFER',
  'OPENING_STOCK',
  'OPENING_BALANCE',
  'STOCK_ADJUSTMENT',
] as const;

export const transactionListQuerySchema = paginationSchema.extend({
  type: z.enum(TRANSACTION_TYPES).optional(),
  status: z.enum(['POSTED', 'VOID']).optional(),
  partyId: idSchema.optional(),
  itemId: idSchema.optional(),
  godownId: idSchema.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type TransactionListQuery = z.input<typeof transactionListQuerySchema>;

export const stockQuerySchema = z.object({
  godownId: idSchema.optional(),
  itemId: idSchema.optional(),
});

export const movementListQuerySchema = paginationSchema.extend({
  itemId: idSchema.optional(),
  godownId: idSchema.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const outstandingQuerySchema = z.object({
  direction: z.enum(['RECEIVABLE', 'PAYABLE']).optional(),
});

export const dashboardQuerySchema = z.object({
  /** Business day in India time, YYYY-MM-DD. Defaults to today. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

// ───────────── Transaction workflow ─────────────

/** Step 2 of the workflow: post exactly what was previewed. */
export const confirmTransactionSchema = z.object({
  previewToken: z.string().min(20).max(2000),
  transaction: postTransactionInputSchema,
});
export type ConfirmTransactionInput = z.input<typeof confirmTransactionSchema>;

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
