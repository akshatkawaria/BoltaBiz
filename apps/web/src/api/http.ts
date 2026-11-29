import { ApiClientError, readApiError } from './client';

export type ApiResult<T> = {
  data: T;
  nextCursor: string | null;
  status: number;
  headers: Headers;
};

type Options = {
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

/**
 * Typed JSON request to our own API. The session cookie is sent automatically
 * (same origin via the Vite proxy). Errors become ApiClientError with the API's code.
 */
export async function api<T>(
  method: string,
  path: string,
  opts: Options = {},
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      signal: opts.signal ?? null,
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined && { 'Content-Type': 'application/json' }),
        ...opts.headers,
      },
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiClientError('NETWORK_ERROR', 'Network request failed');
  }

  if (response.status === 204) {
    return { data: undefined as T, nextCursor: null, status: 204, headers: response.headers };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiClientError('INVALID_RESPONSE', 'Response was not JSON', response.status);
  }

  if (response.ok && typeof body === 'object' && body !== null && 'data' in body) {
    const b = body as { data: T; nextCursor?: string | null };
    return {
      data: b.data,
      nextCursor: b.nextCursor ?? null,
      status: response.status,
      headers: response.headers,
    };
  }
  const failure = readApiError(body);
  if (failure) {
    const { code, message, details } = failure;
    throw new ApiClientError(code, message, response.status, details);
  }
  throw new ApiClientError('INVALID_RESPONSE', 'Unexpected response shape', response.status);
}

export const get = <T>(path: string, signal?: AbortSignal) =>
  api<T>('GET', path, signal ? { signal } : {});
export const post = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  api<T>('POST', path, { body: body ?? {}, ...(headers && { headers }) });

export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, { body });

/** Builds a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}
