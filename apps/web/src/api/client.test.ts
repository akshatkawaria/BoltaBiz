import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiRequest, ApiClientError } from './client';

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const schema = z.object({ value: z.number() });

describe('apiRequest', () => {
  it('returns validated data from a success envelope', async () => {
    mockFetch(200, { data: { value: 42 } });
    await expect(apiRequest('/x', schema)).resolves.toEqual({ value: 42 });
  });

  it('accepts a data envelope even on a non-2xx status', async () => {
    mockFetch(503, { data: { value: 0 } });
    await expect(apiRequest('/x', schema)).resolves.toEqual({ value: 0 });
  });

  it('throws a typed error from an error envelope', async () => {
    mockFetch(409, { error: { code: 'CONFLICT', message: 'Already confirmed' } });
    await expect(apiRequest('/x', schema)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
    });
  });

  it('rejects data that does not match the schema', async () => {
    mockFetch(200, { data: { value: 'not a number' } });
    await expect(apiRequest('/x', schema)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reports network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(apiRequest('/x', schema)).rejects.toBeInstanceOf(ApiClientError);
  });
});
