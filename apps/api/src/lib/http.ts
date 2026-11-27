import type { z } from 'zod';
import { AppError } from './errors.js';

/** Parses a `Cookie` header. Malformed pairs are ignored. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      // ignore undecodable values
    }
  }
  return cookies;
}

/** Opaque pagination cursors: base64url JSON, validated on the way back in. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T extends z.ZodType>(schema: T, cursor: string): z.output<T> {
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new AppError('VALIDATION_ERROR', 'Invalid pagination cursor');
}

/** Builds a page from `limit + 1` fetched rows. */
export function toPage<T>(rows: T[], limit: number, cursorOf: (last: T) => unknown) {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);
  return { data, nextCursor: hasMore && last ? encodeCursor(cursorOf(last)) : null };
}

// India Standard Time has no daylight saving: a fixed +05:30 offset.
export const IST_OFFSET_MS = 330 * 60 * 1000;

/** The business day (India time) as a UTC [start, end) range. */
export function istDayRange(date?: string, now: number = Date.now()) {
  const day = date ?? new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${day}T00:00:00.000Z`) - IST_OFFSET_MS);
  if (Number.isNaN(start.getTime())) throw new AppError('VALIDATION_ERROR', 'Invalid date');
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { day, start, end };
}
