import type { ErrorCode } from '@boltabiz/shared';
import type { z } from 'zod';

export class ApiClientError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE',
    message: string,
    readonly status?: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

/**
 * Calls the API and validates the `{ data }` envelope against `schema`.
 * Some endpoints (e.g. health with 503) return `{ data }` with a non-2xx status,
 * so the body shape decides success, not the status code alone.
 */
export async function apiRequest<T extends z.ZodType>(
  path: string,
  schema: T,
  init?: RequestInit,
): Promise<z.infer<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...init?.headers },
    });
  } catch {
    throw new ApiClientError('NETWORK_ERROR', 'Network request failed');
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiClientError('INVALID_RESPONSE', 'Response was not JSON', response.status);
  }

  if (typeof body === 'object' && body !== null && 'data' in body) {
    const data = schema.safeParse(body.data);
    if (data.success) return data.data;
    throw new ApiClientError('INVALID_RESPONSE', 'Unexpected response data', response.status);
  }

  const failure = readApiError(body);
  if (failure) {
    const { code, message, details } = failure;
    throw new ApiClientError(code, message, response.status, details);
  }
  throw new ApiClientError('INVALID_RESPONSE', 'Unexpected response shape', response.status);
}

/** The API's error envelope `{ error: { code, message, details? } }`, checked without a schema library. */
export function readApiError(
  body: unknown,
): { code: ErrorCode; message: string; details?: unknown } | null {
  if (!body || typeof body !== 'object' || !('error' in body)) return null;
  const error = body.error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, details } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code: code as ErrorCode, message, details };
}
