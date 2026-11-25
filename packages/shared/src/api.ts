import { z } from 'zod';

/** Stable, machine-readable error codes returned by the API. */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'CONFIRMATION_REQUIRED',
  'INSUFFICIENT_STOCK',
  'AMBIGUOUS_REFERENCE',
  'COMMAND_EXPIRED',
  'RATE_LIMITED',
  'AI_PARSE_FAILED',
  'AI_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Every failed request returns this shape. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Every successful request returns `{ data }`. */
export const apiSuccessSchema = <T extends z.ZodType>(data: T) => z.object({ data });

export const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.enum(['up', 'down']),
  uptimeSeconds: z.number().nonnegative(),
  /** Whether voice AI is configured on the server (never includes the key). */
  ai: z.object({ configured: z.boolean(), model: z.string().nullable() }).optional(),
  timestamp: z.iso.datetime(),
});
export type Health = z.infer<typeof healthSchema>;
