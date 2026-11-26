import { ApiError, GoogleGenAI } from '@google/genai';
import { aiExtractionSchema, aiPlanSchema, type AiExtraction, type AiPlan } from '@boltabiz/shared';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { buildUserPrompt, EXTRACTION_SYSTEM_PROMPT, type ExtractionHints } from './prompt.js';

/** Turns a dictated command into a validated extraction. Implementations must not touch the DB. */
export interface TransactionExtractor {
  extract(text: string, hints: ExtractionHints): Promise<AiPlan | AiExtraction>;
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
  z.toJSONSchema(aiPlanSchema, { target: 'draft-2020-12' }),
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

type FailureKind = 'auth' | 'quota' | 'overload' | 'timeout' | 'invalid' | 'other';

export function classifyFailure(error: unknown): FailureKind {
  if (error instanceof AppError && error.code === 'AI_PARSE_FAILED') return 'invalid';
  const status = providerStatus(error);
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'quota';
  if (status !== null && status >= 500) return 'overload';
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  return 'other';
}

/** One model call. Returns parsed JSON; must respect `signal`. */
export type ModelCall = (
  model: string,
  text: string,
  hints: ExtractionHints,
  signal: AbortSignal,
) => Promise<unknown>;

export type ResilienceOptions = {
  /** Primary model first, then fallbacks (tried on timeout, overload or quota errors). */
  models: readonly string[];
  /** Per-attempt timeout. */
  attemptTimeoutMs: number;
  /** Hard limit for the whole extraction, across all attempts and models. */
  totalTimeoutMs: number;
  /** Identical commands within this window reuse the answer instead of spending quota. */
  cacheTtlMs?: number;
  backoffMs?: number;
};

/**
 * Retry policy around any model call:
 * - invalid answer or provider overload (5xx): one more try on the same model;
 * - timeout, quota (429), unknown model or other provider errors: next model;
 * - auth errors (401/403): stop immediately;
 * - everything inside one total time budget, so users always get an answer in bounded time.
 * Successful extractions are cached briefly, keyed by the exact text and catalog hints.
 */
export function createResilientExtractor(
  call: ModelCall,
  opts: ResilienceOptions,
): TransactionExtractor {
  const cache = new Map<string, { value: AiPlan | AiExtraction; expires: number }>();
  const ttl = opts.cacheTtlMs ?? 10 * 60_000;

  return {
    async extract(text, hints) {
      const key = JSON.stringify([text.trim(), hints]);
      const hit = cache.get(key);
      if (hit && hit.expires > Date.now()) return hit.value;

      const deadline = Date.now() + opts.totalTimeoutMs;
      let lastError: unknown = null;

      for (const model of opts.models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const remaining = deadline - Date.now();
          if (remaining < 500) {
            throw toAppError(
              lastError ?? Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
            );
          }
          try {
            const raw = await call(
              model,
              text,
              hints,
              AbortSignal.timeout(Math.min(opts.attemptTimeoutMs, remaining)),
            );
            // A plan; a single-operation answer in the earlier shape is accepted too.
            const asPlan = aiPlanSchema.safeParse(raw);
            const parsed = asPlan.success ? asPlan : aiExtractionSchema.safeParse(raw);
            if (!parsed.success)
              throw new AppError('AI_PARSE_FAILED', 'Could not understand the command');
            cache.set(key, { value: parsed.data, expires: Date.now() + ttl });
            if (cache.size > 500) cache.delete(cache.keys().next().value!);
            return parsed.data;
          } catch (error) {
            lastError = error;
            const kind = classifyFailure(error);
            if (kind === 'auth') throw toAppError(error);
            if ((kind === 'invalid' || kind === 'overload') && attempt === 0) {
              if (kind === 'overload') await sleep(opts.backoffMs ?? 1000);
              continue; // same model once more
            }
            break; // next model
          }
        }
      }
      throw toAppError(lastError);
    },
  };
}

export type GeminiConfig = {
  apiKey: string;
  model: string;
  fallbackModels?: readonly string[];
  /** Per attempt. */
  timeoutMs?: number;
  totalTimeoutMs?: number;
};

/**
 * Gemini-backed extractor using Google's official SDK. Output is constrained to the JSON schema
 * derived from the shared Zod schema, then validated again with Zod. The API key stays on the
 * server and is never logged.
 */
export function createGeminiExtractor({
  apiKey,
  model,
  fallbackModels = [],
  timeoutMs = 20_000,
  totalTimeoutMs = 45_000,
}: GeminiConfig): TransactionExtractor {
  const ai = new GoogleGenAI({ apiKey });

  const call: ModelCall = async (m, text, hints, signal) => {
    const response = await ai.models.generateContent({
      model: m,
      contents: buildUserPrompt(text, hints),
      config: {
        systemInstruction: EXTRACTION_SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
        temperature: 0,
        abortSignal: signal,
      },
    });
    const raw = response.text;
    if (!raw) throw new AppError('AI_PARSE_FAILED', 'The AI returned an empty answer');
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new AppError('AI_PARSE_FAILED', 'The AI returned malformed JSON');
    }
  };

  const models = [model, ...fallbackModels.filter((m) => m && m !== model)];
  return createResilientExtractor(call, { models, attemptTimeoutMs: timeoutMs, totalTimeoutMs });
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
