import type { Request, RequestHandler, Response } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * Small in-memory fixed-window rate limiter, keyed by client IP or a custom key.
 * Enough for a single-instance demo; swap for a shared store before scaling out.
 */
export function rateLimit({
  windowMs,
  max,
  key = (req) => req.ip ?? 'unknown',
}: {
  windowMs: number;
  max: number;
  /** Bucket key; defaults to the client IP. */
  key?: (req: Request, res: Response) => string;
}): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    const bucket = key(req, res);
    let entry = hits.get(bucket);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(bucket, entry);
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      }
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      next(new AppError('RATE_LIMITED', 'Too many requests, please wait and try again'));
      return;
    }
    next();
  };
}
