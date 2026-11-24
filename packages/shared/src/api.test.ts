import { describe, expect, it } from 'vitest';
import { apiErrorSchema, apiSuccessSchema, healthSchema } from './api.js';

describe('API envelope schemas', () => {
  it('accepts a well-formed error envelope', () => {
    const parsed = apiErrorSchema.safeParse({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: [{ path: 'x' }] },
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects an unknown error code', () => {
    const parsed = apiErrorSchema.safeParse({ error: { code: 'OOPS', message: 'x' } });
    expect(parsed.success).toBe(false);
  });

  it('wraps a payload schema in { data }', () => {
    const schema = apiSuccessSchema(healthSchema);
    const parsed = schema.safeParse({
      data: {
        status: 'ok',
        database: 'up',
        uptimeSeconds: 1.5,
        timestamp: new Date().toISOString(),
      },
    });
    expect(parsed.success).toBe(true);
  });
});
