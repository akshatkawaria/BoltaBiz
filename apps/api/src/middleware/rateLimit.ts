import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * Small in-memory fixed-window rate limiter, keyed by client IP.
 * Enough for a single-instance demo; swap for a shared store before scaling out.
 */
export function rateLimit({ windowMs, max }: { windowMs: number; max: number }): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip ?? 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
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
