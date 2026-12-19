import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/** Request fields a client might use to name a business; never accepted after login. */
const FORBIDDEN_KEYS = new Set(['businessid', 'business_id', 'bid', 'tenantid', 'tenant_id']);
const FORBIDDEN_HEADERS = ['x-business-id', 'x-tenant-id'];

const hasForbiddenKey = (value: unknown) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).some((k) => FORBIDDEN_KEYS.has(k.toLowerCase()));

/**
 * Multi-tenant boundary. Every authenticated request acts on exactly one business: the one in
 * the server-side session (`actorOf(res).businessId`). A business id supplied by the client is
 * never used for authorization, and is refused outright, so a forged id fails loudly instead
 * of being silently ignored (or, after a future mistake, silently trusted).
 */
export const tenantGuard: RequestHandler = (req, _res, next) => {
  if (
    hasForbiddenKey(req.body) ||
    hasForbiddenKey(req.query) ||
    FORBIDDEN_HEADERS.some((h) => req.headers[h] !== undefined)
  ) {
    next(
      new AppError(
        'VALIDATION_ERROR',
        'The business comes from your login; do not send a business id with this request',
      ),
    );
    return;
  }
  next();
};
