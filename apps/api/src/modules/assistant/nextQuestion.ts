import {
  godownsIn,
  parsePackageSizeAnswer,
  parseSaleGodownAnswer,
  spokenNumber,
} from '@boltabiz/shared';
import type { PendingQuestion, PlanJson } from './conversations.js';

/**
 * The assistant asks ONE question at a time, the most important first. Answers — a tapped
 * chip, or plain words the shared parsers understand ("pachaas kilo", "dono Godown 1 se") —
 * are written into the plan itself, so the model, the planner and later corrections all see
 * the same plan.
 */

/** Product, then party, then quantity, then package size, then godown, then rate, then payment. */
const PRIORITY: Record<string, number> = {
  intent: 0,
  item: 1,
  party: 2,
  quantity: 3,
  unit: 4,
  unitSize: 5,
  godown: 6,
  allocation: 6,
  toGodown: 6,
  rate: 7,
  paymentAmount: 8,
  paymentMode: 8,
  date: 9,
};

type Clarification = {
  field: string;
  reason: string;
  operationIndex?: number;
  lineIndex?: number;
  mention?: string | null;
  message: string;
  options: { id: string; label: string }[];
  params?: Record<string, string>;
  appliesTo?: { operationIndex: number; lineIndex: number; party?: string | null }[];
};

export const NEW_PARTY_CHIP = '__new_party__';

export function questionKey(c: Clarification): string {
  const where = c.appliesTo
    ? c.appliesTo.map((a) => `${a.operationIndex}.${a.lineIndex}`).join('+')
    : `${c.operationIndex ?? 0}.${c.lineIndex ?? '-'}`;
  return `${c.field}:${c.reason}:${where}:${c.mention ?? ''}`.slice(0, 200);
}

/** The single question to ask now (null when there is nothing to ask). */
export function pickQuestion(clarifications: readonly Clarification[]): PendingQuestion | null {
  if (clarifications.length === 0) return null;
  const sorted = [...clarifications].sort(
    (a, b) =>
      (PRIORITY[a.field] ?? 20) - (PRIORITY[b.field] ?? 20) ||
      (a.operationIndex ?? 0) - (b.operationIndex ?? 0) ||
      (a.lineIndex ?? 0) - (b.lineIndex ?? 0),
  );
  const c = sorted[0]!;
  return {
    key: questionKey(c),
    field: c.field,
    reason: c.reason,
    operationIndex: c.operationIndex ?? 0,
    lineIndex: c.lineIndex ?? null,
    appliesTo: c.appliesTo ?? null,
    params: c.params ?? {},
    options: c.options,
    ask: askText(c),
    chips: chipsFor(c),
  };
}

function chipsFor(c: Clarification): { id: string; label: string }[] {
  const p = c.params ?? {};
  switch (c.field) {
    case 'godown':
      // Several sales at once: "Dono G1 se" answers all of them; different godowns are said.
      if (c.appliesTo && c.appliesTo.length > 1) {
        const all = c.appliesTo.length === 2 ? 'Dono' : 'Sab';
        return c.options.slice(0, 6).map((o) => ({
          id: `same:${o.id}`,
          label: `${all} ${o.label.split(' · ')[0]} se`,
        }));
      }
      return c.options.slice(0, 6);
    case 'unitSize':
      return c.options.map((o) => ({
        id: o.id,
        label: `${o.id} ${p.base ?? 'kg'} wali ${p.unit ?? ''}`.trim(),
      }));
    case 'party':
      return c.options
        .slice(0, 8)
        .map((o) => (o.id === NEW_PARTY_CHIP ? { id: o.id, label: `Nayi party: ${o.label}` } : o));
    default:
      return c.options.slice(0, 8);
  }
}

function askText(c: Clarification): string {
  const p = c.params ?? {};
  const steps = c.appliesTo
    ? `steps ${[...new Set(c.appliesTo.map((a) => a.operationIndex + 1))].join(', ')}`
    : `step ${(c.operationIndex ?? 0) + 1}`;
  switch (c.field) {
    case 'unitSize':
      return c.reason === 'AMBIGUOUS'
        ? `Which ${p.unit} of ${p.item} is it: ${p.sizes} ${p.base}? (${steps})`
        : `How many kg does one ${p.unit} of ${p.item} weigh? (${steps})`;
    case 'godown':
      return c.appliesTo && c.appliesTo.length > 1
        ? `Will the sales to ${(p.parties ?? '').split('|').join(' and ')} go from the same godown or different godowns, and which? (${steps})`
        : `Which godown? (${steps})`;
    case 'party':
      return c.reason === 'AMBIGUOUS'
        ? `Which party: ${c.options
            .filter((o) => o.id !== NEW_PARTY_CHIP)
            .map((o) => o.label)
            .join(' or ')}? (${steps})`
        : `Which party is "${c.mention ?? ''}" — an existing one or a new party? (${steps})`;
    case 'item':
      return `Which product${c.mention ? ` is "${c.mention}"` : ''}: ${c.options
        .map((o) => o.label)
        .slice(0, 5)
        .join(' or ')}? (${steps})`;
    case 'quantity':
      return `How much? (${steps})`;
    case 'rate':
      return c.options.length
        ? `Is the price per ${c.options.map((o) => o.label).join(' or ')}? (${steps})`
        : `What is the price per ${p.unit ?? 'unit'}? (${steps})`;
    case 'paymentAmount':
      return c.reason === 'NOT_EXACT'
        ? `Rs ${p.paid} paid but the bill is Rs ${p.total}: how much should be recorded as paid? (${steps})`
        : `How much was paid? (${steps})`;
    case 'paymentMode':
      return `Paid in cash, UPI or bank? (${steps})`;
    case 'date':
      return `How many days ago was it? (0 = today) (${steps})`;
    default:
      return `${c.message} (${steps})`;
  }
}

type Line = Record<string, unknown>;
type Op = { party?: unknown; lines?: Line[]; payment?: Record<string, unknown>; daysAgo?: unknown };

/**
 * Writes an answer to the current question into the plan. Returns the new plan, or null when
 * the words do not clearly answer it (the model then reads them with the rest of the message).
 */
export function applyAnswer(
  plan: PlanJson,
  q: PendingQuestion,
  answer: { optionId: string } | { text: string },
  godowns: readonly { id: string; code: string; name: string; nameHi?: string | null }[],
): PlanJson | null {
  const next = structuredClone(plan) as PlanJson & { operations: Op[] };
  const targets = q.appliesTo ?? [
    { operationIndex: q.operationIndex, lineIndex: q.lineIndex ?? 0 },
  ];
  const lineAt = (t: { operationIndex: number; lineIndex: number }) =>
    next.operations[t.operationIndex]?.lines?.[t.lineIndex];
  const option = 'optionId' in answer ? q.options.find((o) => o.id === answer.optionId) : undefined;
  const text = 'text' in answer ? answer.text : null;
  const codeOf = (id: string) => godowns.find((g) => g.id === id)?.code ?? null;
  const setLines = (field: string, value: unknown) => {
    let set = false;
    for (const t of targets) {
      const l = lineAt(t);
      if (l) {
        l[field] = value;
        set = true;
      }
    }
    return set ? next : null;
  };

  switch (q.field) {
    case 'unitSize': {
      const kg =
        option?.id ??
        (text
          ? parsePackageSizeAnswer(
              text,
              q.options.map((o) => o.id),
            )
          : null);
      return kg ? setLines('unitSize', { quantity: kg, unit: 'kg' }) : null;
    }
    case 'godown': {
      if ('optionId' in answer) {
        const id = answer.optionId.replace(/^same:/, '');
        const code = codeOf(id);
        return code ? setLines('godown', code) : null;
      }
      const sales = targets.map((t, i) => ({
        key: String(i),
        party: q.appliesTo?.[i]?.party ?? null,
      }));
      const parsed =
        targets.length > 1
          ? parseSaleGodownAnswer(text!, godowns, sales)
          : (() => {
              const found = [...new Set(godownsIn(text!, godowns).map((g) => g.godown.id))];
              return found.length === 1 ? ({ '0': found[0]! } as Record<string, string>) : null;
            })();
      if (!parsed) return null;
      targets.forEach((t, i) => {
        const l = lineAt(t);
        const code = codeOf(parsed[String(i)]!);
        if (l && code) l.godown = code;
      });
      return next;
    }
    case 'party': {
      const op = next.operations[q.operationIndex];
      if (!op) return null;
      if (option?.id === NEW_PARTY_CHIP) {
        op.party = option.label;
        return next;
      }
      const name = option?.label ?? (text ? uniqueLabelIn(text, q.options) : null);
      if (!name) return null;
      op.party = name;
      return next;
    }
    case 'item': {
      const name = option?.label ?? (text ? uniqueLabelIn(text, q.options) : null);
      return name ? setLines('item', name) : null;
    }
    case 'rate':
      if (q.options.length && option) return setLines('rateUnit', option.label);
      return null;
    case 'unit': {
      const unit = option?.label ?? (text ? uniqueLabelIn(text, q.options) : null);
      return unit ? setLines('unit', unit) : null;
    }
    case 'paymentMode': {
      const op = next.operations[q.operationIndex];
      const mode = option?.id ?? (text ? modeIn(text) : null);
      if (!op || !mode) return null;
      op.payment = { ...(op.payment ?? {}), mode };
      return next;
    }
    case 'date': {
      const n = text ? spokenNumber(text) : null;
      const op = next.operations[q.operationIndex];
      if (!op || n === null) return null;
      op.daysAgo = String(Math.round(Number(n)));
      return next;
    }
    default:
      return null;
  }
}

/** The one option whose name appears in the words, if exactly one does. */
function uniqueLabelIn(text: string, options: readonly { id: string; label: string }[]) {
  const said = text.toLowerCase();
  const found = options.filter(
    (o) => o.id !== NEW_PARTY_CHIP && said.includes(o.label.toLowerCase()),
  );
  return found.length === 1 ? found[0]!.label : null;
}

function modeIn(text: string): string | null {
  const said = text.toLowerCase();
  if (/\b(cash|nakad|naqad)\b|नकद|कैश/.test(said)) return 'CASH';
  if (/\b(upi|phonepe|gpay|paytm|online)\b|यूपीआई/.test(said)) return 'UPI';
  if (/\b(bank|neft|rtgs|cheque|check)\b|बैंक|चेक/.test(said)) return 'BANK';
  return null;
}
