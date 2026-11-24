import { describe, expect, it } from 'vitest';
import { loadRootEnvFile } from '../../src/config/loadEnvFile.js';
import { createGeminiExtractor } from '../../src/modules/voice/extractor.js';

// Opt-in: `pnpm --filter @boltabiz/api test:live`. Calls the real Gemini API (uses quota;
// the free tier allows ~5 requests/minute, so calls are spaced out). Never part of `pnpm test`.
loadRootEnvFile();
const apiKey = process.env.GEMINI_API_KEY;
// `||`, not `??`: an empty GEMINI_MODEL= line in .env means "use the default".
const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const hints = {
  items: ['Gehun', 'Chana', 'Toor Dal', 'Moong Dal', 'Cheeni', 'Basmati Chawal'],
  units: ['kg', 'quintal', 'bori', 'katta'],
  godowns: ['G1 (Mandi Road Godown)', 'G2 (Station Road Godown)'],
};
const pause = () => new Promise((r) => setTimeout(r, 13_000));

describe.skipIf(!apiKey)(`live Gemini extraction (${model})`, () => {
  const extractor = createGeminiExtractor({ apiKey: apiKey ?? '', model, timeoutMs: 45_000 });

  it('example 1: purchase with bag size and per-quintal rate', async () => {
    const x = await extractor.extract(
      'Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.',
      hints,
    );
    expect(x.intent).toBe('PURCHASE');
    expect(x.party?.toLowerCase()).toContain('sharma');
    expect(x.lines[0]).toMatchObject({
      quantity: '50',
      rate: '4200',
      unitSize: { quantity: '50' },
    });
    expect(x.lines[0]?.rateUnit?.toLowerCase()).toContain('quintal');
    await pause();
  });

  it('example 2: sale with total and partial cash, no invented rate or godown', async () => {
    const x = await extractor.extract(
      'Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.',
      hints,
    );
    expect(x.intent).toBe('SALE');
    expect(x.totalAmount).toBe('25000');
    expect(x.lines[0]).toMatchObject({ quantity: '10', rate: null, godown: null });
    expect(x.payment).toMatchObject({ status: 'PARTIAL', amount: '2000', mode: 'CASH' });
    await pause();
  });

  it('example 3: transfer between godowns', async () => {
    const x = await extractor.extract(
      'Godown 1 se 20 bori chana Godown 2 mein transfer karo.',
      hints,
    );
    expect(x.intent).toBe('STOCK_TRANSFER');
    expect(x.lines[0]?.godown).toMatch(/1/);
    expect(x.lines[0]?.toGodown).toMatch(/2/);
  });
});
