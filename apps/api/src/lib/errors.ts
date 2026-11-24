import type { ErrorCode } from '@boltabiz/shared';

const DEFAULT_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  COMMAND_EXPIRED: 410,
  CONFIRMATION_REQUIRED: 428,
  INSUFFICIENT_STOCK: 422,
  AMBIGUOUS_REFERENCE: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  AI_PARSE_FAILED: 502,
  AI_UNAVAILABLE: 503,
  SERVICE_UNAVAILABLE: 503,
};

/** An expected, client-safe error. Anything else is reported as INTERNAL_ERROR. */
export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    status?: number,
    /** Underlying error, for server logs only (never sent to clients). */
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
    this.status = status ?? DEFAULT_STATUS[code];
  }
}
