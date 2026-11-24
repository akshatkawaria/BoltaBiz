import { ApiError, GoogleGenAI } from '@google/genai';
import { aiExtractionSchema, type AiExtraction } from '@boltabiz/shared';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { buildUserPrompt, EXTRACTION_SYSTEM_PROMPT, type ExtractionHints } from './prompt.js';

/** Turns a dictated command into a validated extraction. Implementations must not touch the DB. */
export interface TransactionExtractor {
  extract(text: string, hints: ExtractionHints): Promise<AiExtraction>;
}

/**
 * Gemini's constrained decoding rejects schemas with many value matchers ("too many states").
 * Send it the shape only (types, enums, nullability, required keys); the full Zod schema,
 * with patterns and limits, still validates every answer afterwards.
 */
const DROP_KEYS = new Set([
  '$schema',
  'pattern',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'additionalProperties',
]);

export function simplifyJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(simplifyJsonSchema);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !DROP_KEYS.has(key))
      .map(([key, value]) => [key, simplifyJsonSchema(value)]),
  );
}

export const RESPONSE_JSON_SCHEMA = simplifyJsonSchema(
  z.toJSONSchema(aiExtractionSchema, { target: 'draft-2020-12' }),
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * HTTP status of a Gemini SDK error. Checked structurally, not with `instanceof`, because the
 * SDK class can be loaded through more than one module path (bundlers, test runners).
 */
function providerStatus(error: unknown): number | null {
  if (error instanceof ApiError) return error.status;
  // Errors from another realm fail `instanceof Error`, so check the shape only.
  if (typeof error === 'object' && error !== null && 'name' in error && 'status' in error) {
    return error.name === 'ApiError' && typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

/** Provider overload (503) is retried briefly; quota (429) and auth errors are not. */
const isOverloaded = (error: unknown) => {
  const status = providerStatus(error);
  return status === 503 || status === 500;
};

export type GeminiConfig = {
  apiKey: string;
  model: string;
  timeoutMs?: number;
};

/**
 * Gemini-backed extractor using Google's official SDK. Output is constrained to the JSON schema
 * derived from the shared Zod schema, then validated again with Zod. The API key stays on the
 * server and is never logged.
 */
export function createGeminiExtractor({
  apiKey,
  model,
  timeoutMs = 20_000,
}: GeminiConfig): TransactionExtractor {
  const ai = new GoogleGenAI({ apiKey });

  async function callOnce(text: string, hints: ExtractionHints): Promise<unknown> {
    const response = await ai.models.generateContent({
      model,
      contents: buildUserPrompt(text, hints),
      config: {
        systemInstruction: EXTRACTION_SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
        temperature: 0,
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    });
    const raw = response.text;
    if (!raw) throw new AppError('AI_PARSE_FAILED', 'The AI returned an empty answer');
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new AppError('AI_PARSE_FAILED', 'The AI returned malformed JSON');
    }
  }

  return {
    async extract(text, hints) {
      // Up to 3 attempts: retry a malformed/invalid answer once, and provider overload twice
      // with backoff. Quota and auth errors fail immediately.
      let invalidAnswers = 0;
      for (let attempt = 1; ; attempt++) {
        try {
          const parsed = aiExtractionSchema.safeParse(await callOnce(text, hints));
          if (parsed.success) return parsed.data;
          invalidAnswers += 1;
          if (invalidAnswers >= 2) {
            throw new AppError('AI_PARSE_FAILED', 'Could not understand the command');
          }
        } catch (error) {
          const retryable =
            (error instanceof AppError && error.code === 'AI_PARSE_FAILED' && invalidAnswers < 2) ||
            isOverloaded(error);
          if (!retryable || attempt >= 3) throw toAppError(error);
          if (isOverloaded(error)) await sleep(attempt * 1500);
        }
      }
    },
  };
}

/** Maps SDK and network failures to safe API errors (no key, no raw provider messages). */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const cause = { cause: error };
  const status = providerStatus(error);
  if (status !== null) {
    if (status === 429) {
      return new AppError(
        'RATE_LIMITED',
        'The AI service is busy, try again shortly',
        undefined,
        undefined,
        cause,
      );
    }
    if (status === 400 || status === 401 || status === 403) {
      return new AppError(
        'AI_UNAVAILABLE',
        'The AI service rejected the request; check the server AI configuration',
        undefined,
        undefined,
        cause,
      );
    }
    return new AppError(
      'AI_UNAVAILABLE',
      'The AI service is unavailable, try again',
      undefined,
      undefined,
      cause,
    );
  }
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new AppError(
      'AI_UNAVAILABLE',
      'The AI service took too long to answer, try again',
      undefined,
      undefined,
      cause,
    );
  }
  return new AppError(
    'AI_UNAVAILABLE',
    'The AI service is unavailable, try again',
    undefined,
    undefined,
    cause,
  );
}
