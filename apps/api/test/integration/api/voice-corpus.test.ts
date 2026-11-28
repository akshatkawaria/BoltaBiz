import { readFileSync } from 'node:fs';
import { aiPlanSchema, type AiPlan, type VoicePlanAnswers } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, type Agent } from './helpers.js';

/**
 * Replay corpus from the live voice QA rounds.
 *
 * Each entry in `voice-corpus.json` is a prompt that was run end to end against the real Gemini
 * model, the extraction Gemini actually returned, the answers given to the app's questions
 * (by option label, so database ids do not matter) and the outcome that was checked by hand.
 * Here the same extraction is replayed (no AI call, no quota) through the real API on the demo
 * fixture, and the outcome must match. Ready plans are also confirmed: every operation is
 * posted once and a retry with the same key adds nothing.
 *
 * Regenerate entries with the QA runner (`/tmp/claude-0/qa2`), never by hand-editing outcomes.
 */
type Snapshot = {
  status: string;
  firstAsks: string[];
  canPost: boolean | null;
  newParties: string[] | null;
  ops: unknown[] | null;
  count: string[] | null;
  summary: Record<string, unknown> | null;
};
type Entry = {
  id: string;
  text: string;
  extraction: AiPlan;
  answers: Record<string, string | null>;
  snapshot: Snapshot;
};
const CORPUS = JSON.parse(
  readFileSync(new URL('./voice-corpus.json', import.meta.url), 'utf8'),
) as Record<string, Entry>;

/** Returns exactly one entry's recording (the same prompt text may be recorded twice). */
class Replay implements TransactionExtractor {
  constructor(private readonly entry: Entry) {}
  async extract(text: string) {
    if (text !== this.entry.text) throw new AppError('AI_PARSE_FAILED', 'no recording');
    return aiPlanSchema.parse(this.entry.extraction);
  }
}

type Question = {
  operationIndex?: number;
  field: string;
  reason: string;
  lineIndex?: number;
  allocationIndex?: number;
  options: { id: string; label: string }[];
  appliesTo?: { operationIndex: number; lineIndex: number }[];
};

// Same answering policy as the live QA runner.
const DEFAULTS: Record<string, string> = {
  party: 'NEW',
  godown: 'G1',
  toGodown: 'G2',
  paymentMode: 'CASH',
  allocation: 'G2',
  rate: 'SPOKEN',
  unit: 'bori',
};
const pick = (q: Question, want: string) => {
  const w = want.toLowerCase();
  return q.options.find(
    (o) =>
      o.label.toLowerCase() === w || o.label.toLowerCase().startsWith(`${w} `) || o.id === want,
  )?.id;
};
function answerFor(q: Question, overrides: Record<string, string | null>) {
  const key = `${q.operationIndex ?? 0}:${q.field}`;
  const want =
    key in overrides
      ? overrides[key]
      : q.field in overrides
        ? overrides[q.field]
        : DEFAULTS[q.field];
  if (want === undefined || want === null) return undefined;
  const line = (l: Record<string, unknown>) => ({ line: l });
  switch (q.field) {
    case 'party':
      if (want === 'NEW')
        return q.options.some((o) => o.id === '__new_party__') || q.reason === 'NAME_TAKEN'
          ? { newParty: true as const }
          : undefined;
      return pick(q, want) ? { partyId: pick(q, want) } : undefined;
    case 'paymentMode':
      return { paymentMode: want as 'CASH' };
    case 'paymentAmount':
      return { paymentAmount: want };
    case 'rate':
      if (q.options.length > 0) {
        const id = want === 'SPOKEN' ? q.options[0]?.id : pick(q, want);
        return id ? line({ rateUnitId: id }) : undefined;
      }
      return want === 'SPOKEN' ? undefined : line({ rate: want });
    case 'allocation':
      if (q.options.length) return line({ remainderGodownId: pick(q, want) });
      return want === 'G2' ? undefined : line({ quantity: want });
    case 'godown': {
      const id = pick(q, want);
      if (!id) return undefined;
      if (q.allocationIndex === undefined) return line({ godownId: id });
      const allocations: { godownId?: string }[] = [];
      for (let j = 0; j <= q.allocationIndex; j++) allocations.push({});
      allocations[q.allocationIndex] = { godownId: id };
      return line({ allocations });
    }
    case 'toGodown':
      return pick(q, want) ? line({ toGodownId: pick(q, want) }) : undefined;
    case 'item':
      return pick(q, want) ? line({ itemId: pick(q, want) }) : undefined;
    case 'unit':
      return pick(q, want) ? line({ unitId: pick(q, want) }) : undefined;
    case 'quantity':
      return line({ quantity: want });
    case 'unitSize':
      return q.options.length
        ? pick(q, want) && line({ unitSize: pick(q, want) })
        : line({ unitSize: want });
    default:
      return undefined;
  }
}
function nextAnswers(
  questions: Question[],
  prev: VoicePlanAnswers,
  overrides: Record<string, string | null>,
): VoicePlanAnswers | null {
  const ops = structuredClone(prev.operations) as Record<string, unknown>[];
  let any = false;
  for (const q of questions) {
    // A plan-level question is answered at every place it applies to (per-step overrides
    // such as "1:godown" still apply to their own step).
    const targets = q.appliesTo ?? [
      { operationIndex: q.operationIndex ?? 0, lineIndex: q.lineIndex ?? 0 },
    ];
    for (const { operationIndex: i, lineIndex: li } of targets) {
      const a = answerFor({ ...q, operationIndex: i }, overrides) as
        (Record<string, unknown> & { line?: Record<string, unknown> }) | undefined;
      if (!a) continue;
      any = true;
      while (ops.length <= i) ops.push({});
      const { line, ...rest } = a;
      Object.assign(ops[i]!, rest);
      if (line) {
        const lines = ((ops[i]!.lines as Record<string, unknown>[] | undefined) ??= []);
        while (lines.length <= li) lines.push({});
        const before = lines[li]!;
        const allocations = line.allocations as { godownId?: string }[] | undefined;
        lines[li] = {
          ...before,
          ...line,
          ...(allocations && {
            allocations: allocations.map((x, j) => ({
              ...((before.allocations as object[] | undefined)?.[j] ?? {}),
              ...x,
            })),
          }),
        };
        ops[i]!.lines = lines;
      }
    }
  }
  return any ? { operations: ops } : null;
}

type Line = {
  godown?: { code: string };
  toGodown?: { code: string } | null;
  item?: { name: string };
  quantity: string;
  unit?: { code: string };
  quantityBase: string;
  rate: string | null;
  rateUnit?: { code: string } | null;
  amount: string;
};
type Op = {
  type: string;
  party?: { name: string; isNew?: boolean } | null;
  totalAmount: string;
  paidAmount: string;
  creditAmount: string;
  paymentMode: string | null;
  lines: Line[];
};
const opView = (o: Op) => ({
  type: o.type,
  party: o.party?.name ?? null,
  isNew: o.party?.isNew ?? false,
  total: o.totalAmount,
  paid: o.paidAmount,
  credit: o.creditAmount,
  mode: o.paymentMode,
  lines: o.lines.map((l) => [
    (l.godown?.code ?? 'undefined') + (l.toGodown ? `>${l.toGodown.code}` : ''),
    l.item?.name,
    l.quantity,
    l.unit?.code,
    l.quantityBase,
    l.rate,
    l.rateUnit?.code,
    l.amount,
  ]),
});
/** JSON round trip, so undefined entries compare like the recorded snapshot. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x ?? null)) as T;

const db = createTestDb();
let owner: Agent;
beforeEach(async () => {
  await resetAllData(db);
  await seedDemo(db);
});
afterAll(async () => {
  await db.$disconnect();
});

const counts = async () => ({ t: await db.transaction.count(), p: await db.party.count() });

describe('voice replay corpus (recorded live Gemini extractions)', () => {
  for (const entry of Object.values(CORPUS)) {
    it(`${entry.id}: ${entry.text.slice(0, 70)}`, async () => {
      owner = await loginAs(buildApp(db, { extractor: new Replay(entry) }), DEMO.owner.phone);
      const before = await counts();
      let res = await owner.post('/api/v1/voice/interpret').send({ text: entry.text });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      let d = res.body.data;
      const firstAsks = (d.clarifications as Question[]).map(
        (q) => `${q.operationIndex ?? 0}:${q.field}:${q.reason}`,
      );
      let answers: VoicePlanAnswers = { operations: [] };
      for (let round = 0; d.status === 'NEEDS_CLARIFICATION' && round < 5; round++) {
        const next = nextAnswers(d.clarifications as Question[], answers, entry.answers);
        if (!next || JSON.stringify(next) === JSON.stringify(answers)) break;
        answers = next;
        res = await owner
          .post('/api/v1/voice/interpret')
          .send({ text: entry.text, extraction: d.extraction, answers });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        d = res.body.data;
      }
      expect(await counts()).toEqual(before); // nothing written before confirmation

      const want = entry.snapshot;
      expect(d.status).toBe(want.status);
      expect(firstAsks).toEqual(want.firstAsks);
      const ops = d.plan
        ? (d.plan.operations as Op[]).map(opView)
        : d.preview
          ? [opView(d.preview.transaction as Op)]
          : null;
      expect(plain(ops)).toEqual(want.ops);
      if (want.newParties)
        expect(
          d.plan
            ? d.plan.newParties.map((p: { name: string; type: string }) => `${p.name}:${p.type}`)
            : [],
        ).toEqual(want.newParties);
      if (want.summary) expect(d.plan.summary).toMatchObject(plain(want.summary));
      if (want.count)
        expect(
          d.stockCount.map(
            (l: {
              godown: { code: string };
              item: { name: string };
              counted: string;
              unit: string;
              status: string;
            }) => `${l.godown.code} ${l.item.name} ${l.counted} ${l.unit} ${l.status}`,
          ),
        ).toEqual(want.count);
      expect(d.plan?.canPost ?? d.preview?.canPost ?? null).toBe(want.canPost);

      // Ready and postable: confirm once, then retry with the same key.
      const confirm = d.plan?.confirm ?? d.preview?.confirm;
      if (want.status === 'READY' && confirm) {
        const path = d.plan ? '/api/v1/plans' : '/api/v1/transactions';
        const key = newKey();
        const first = await owner.post(path).set('Idempotency-Key', key).send(confirm);
        expect(first.status, JSON.stringify(first.body)).toBe(201);
        const mid = await counts();
        expect(mid.t - before.t).toBe(ops!.length);
        expect(mid.p - before.p).toBe(want.newParties?.length ?? 0);
        const again = await owner.post(path).set('Idempotency-Key', key).send(confirm);
        expect(again.status).toBe(200);
        expect(await counts()).toEqual(mid);
      }
    });
  }
});
