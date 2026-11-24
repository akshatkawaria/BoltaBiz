import type { z } from 'zod';
import { AppError } from './errors.js';

/** Validates untrusted input at a service boundary, throwing a VALIDATION_ERROR with field issues. */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Invalid input',
      result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }
  return result.data;
}
