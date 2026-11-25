import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import {
  classifyFailure,
  createResilientExtractor,
  type ModelCall,
} from '../../src/modules/voice/extractor.js';

const GOOD = {
  intent: 'STOCK_TRANSFER',
  party: null,
  lines: [],
  totalAmount: null,
  payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
  unclear: [],
};
const hints = { items: ['Chana'], units: ['bori'], godowns: ['G1'] };
const apiError = (status: number) =>
  Object.assign(new Error(`status ${status}`), { name: 'ApiError', status });

/** A scripted model: each call takes the next behaviour for that model. */
function script(plan: Record<string, ('ok' | 'bad' | 'hang' | number)[]>) {
  const calls: string[] = [];
  const call: ModelCall = (model, _text, _hints, signal) => {
    calls.push(model);
    const step = plan[model]?.shift() ?? 'ok';
    if (step === 'ok') return Promise.resolve(GOOD);
    if (step === 'bad') return Promise.resolve({ intent: 'NONSENSE' });
    if (step === 'hang') {
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
        ),
      );
    }
    return Promise.reject(apiError(step));
  };
  return { call, calls };
}

const opts = {
  models: ['primary', 'fallback'],
  attemptTimeoutMs: 80,
  totalTimeoutMs: 1_000,
  backoffMs: 1,
};

describe('extractor resilience', () => {
  it('uses the primary model when it answers', async () => {
    const { call, calls } = script({});
    await expect(createResilientExtractor(call, opts).extract('x', hints)).resolves.toMatchObject({
      intent: 'STOCK_TRANSFER',
    });
    expect(calls).toEqual(['primary']);
  });

  it('falls back to the next model on timeout, quota and unknown model', async () => {
    for (const failure of ['hang', 429, 404] as const) {
      const { call, calls } = script({ primary: [failure] });
      await expect(createResilientExtractor(call, opts).extract('x', hints)).resolves.toBeTruthy();
      expect(calls, String(failure)).toEqual(['primary', 'fallback']);
    }
  });

  it('retries the same model once on overload or an invalid answer', async () => {
    for (const failure of [503, 'bad'] as const) {
      const { call, calls } = script({ primary: [failure] });
      await createResilientExtractor(call, opts).extract('x', hints);
      expect(calls, String(failure)).toEqual(['primary', 'primary']);
    }
  });

  it('stops immediately on an authentication error', async () => {
    const { call, calls } = script({ primary: [403] });
    const error = await createResilientExtractor(call, opts)
      .extract('x', hints)
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_UNAVAILABLE');
    expect(calls).toEqual(['primary']);
  });

  it('reports quota exhaustion on every model as RATE_LIMITED', async () => {
    const { call } = script({ primary: [429], fallback: [429] });
    const error = await createResilientExtractor(call, opts)
      .extract('x', hints)
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('RATE_LIMITED');
  });

  it('never exceeds the total time budget', async () => {
    const { call } = script({ primary: ['hang', 'hang'], fallback: ['hang', 'hang'] });
    const started = Date.now();
    const error = await createResilientExtractor(call, {
      ...opts,
      attemptTimeoutMs: 500,
      totalTimeoutMs: 300,
    })
      .extract('x', hints)
      .catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(900);
    expect((error as AppError).message).toMatch(/too long/);
  });

  it('reuses a recent answer for the same command instead of spending quota', async () => {
    const { call, calls } = script({});
    const extractor = createResilientExtractor(call, opts);
    await extractor.extract('chana 20 bori', hints);
    await extractor.extract('chana 20 bori', hints);
    await extractor.extract('chana 21 bori', hints);
    expect(calls).toEqual(['primary', 'primary']);
  });

  it('classifies provider failures', () => {
    expect(classifyFailure(apiError(401))).toBe('auth');
    expect(classifyFailure(apiError(429))).toBe('quota');
    expect(classifyFailure(apiError(503))).toBe('overload');
    expect(classifyFailure(Object.assign(new Error(''), { name: 'TimeoutError' }))).toBe('timeout');
    expect(classifyFailure(new AppError('AI_PARSE_FAILED', 'x'))).toBe('invalid');
    expect(classifyFailure(apiError(400))).toBe('other');
  });
});
