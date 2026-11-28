import { describe, expect, it } from 'vitest';
import {
  idempotencyKeyForPreview,
  isCancellation,
  isExplicitConfirmation,
} from './conversation.js';

describe('explicit confirmation (the user’s own words)', () => {
  it.each([
    'Haan, record kar do.',
    'haan ji',
    'Confirm.',
    'Bilkul, save kar do',
    'ok kar do',
    'हाँ, रिकॉर्ड कर दो',
    'ठीक है, सेव कर दीजिए',
    'Yes, please save it',
    'pakka',
  ])('yes: %s', (said) => expect(isExplicitConfirmation(said)).toBe(true));

  it.each([
    'nahi, ruko',
    'haan lekin 6 bori thi',
    'Actually 5 bori nahi, 6 bori thi',
    'haan 6 bori',
    'cancel kar do',
    'नहीं, मत करो',
    'abhi nahi',
    'kimat kya hai',
    'Godown 1 se',
    '',
    'wait, change the price',
  ])('not a yes: %s', (said) => expect(isExplicitConfirmation(said)).toBe(false));

  it('recognises a cancellation', () => {
    expect(isCancellation('rehne do')).toBe(true);
    expect(isCancellation('Cancel kar do')).toBe(true);
    expect(isCancellation('रहने दो, मत करो')).toBe(true);
    expect(isCancellation('haan record kar do')).toBe(false);
  });
});

describe('idempotency key per preview', () => {
  it('is stable for one preview, different for another, and short enough', () => {
    const a = idempotencyKeyForPreview('token-a'.repeat(40));
    expect(idempotencyKeyForPreview('token-a'.repeat(40))).toBe(a);
    expect(idempotencyKeyForPreview('token-b'.repeat(40))).not.toBe(a);
    expect(a.length).toBeLessThanOrEqual(96);
    expect(a).toMatch(/^assistant-[0-9a-f]{16}-\d+$/);
  });
});
