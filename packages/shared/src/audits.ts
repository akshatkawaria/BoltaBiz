import { z } from 'zod';
import { idSchema } from './inputs.js';

/** Counted quantity: zero allowed (an empty godown slot is a valid count), up to 3 decimals. */
export const countQuantitySchema = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === 'number' ? String(value) : value.trim()))
  .pipe(
    z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Count must be a number with at most 3 decimals'),
  );

export const createAuditSchema = z.object({
  godownId: idSchema,
  notes: z.string().trim().max(300).optional(),
});
export type CreateAuditInput = z.input<typeof createAuditSchema>;

export const recordCountsSchema = z
  .object({
    lines: z
      .array(z.object({ itemId: idSchema, quantity: countQuantitySchema, unitId: idSchema }))
      .min(1)
      .max(100),
    source: z.enum(['MANUAL', 'VOICE']).default('MANUAL'),
    /** The dictated text, kept with voice counts for traceability. */
    voiceText: z.string().trim().max(600).optional(),
  })
  .refine((v) => new Set(v.lines.map((l) => l.itemId)).size === v.lines.length, {
    message: 'Each product can appear only once per request',
    path: ['lines'],
  });
export type RecordCountsInput = z.input<typeof recordCountsSchema>;

export const approveAuditSchema = z.object({
  /** Required for every product whose count differs from the records. */
  reasons: z
    .array(
      z.object({ itemId: idSchema, reason: z.string().trim().min(3, 'Give a reason').max(300) }),
    )
    .max(100)
    .default([]),
});
export type ApproveAuditInput = z.input<typeof approveAuditSchema>;

export const cancelAuditSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export const auditListQuerySchema = z.object({
  status: z.enum(['DRAFT', 'APPROVED', 'CANCELLED']).optional(),
  godownId: idSchema.optional(),
});
