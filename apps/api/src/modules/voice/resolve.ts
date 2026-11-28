import {
  NEW_PARTY_OPTION,
  NEW_PARTY_REF_PREFIX,
  postTransactionInputSchema,
  toAiPlan,
  type AiExtraction,
  type AiLine,
  type AiOperation,
  type AiPlan,
  type ClarificationField,
  type ClarificationReason,
  type PaymentModeInput,
  type PostTransactionInput,
  type voiceAnswersSchema,
  type voicePlanAnswersSchema,
} from '@boltabiz/shared';
import type { z } from 'zod';
import { dec, roundMoney, roundQty, sum, type Dec } from '../../domain/decimal.js';
import {
  matchByName,
  matchGodown,
  matchPartyName,
  isWalkInCustomer,
  mentionedIn,
  nounBaseForm,
  normalizeForMatch,
  partyNameFromMention,
  type Candidate,
  type MatchResult,
} from '../../domain/matching.js';
import { buildPostingPlan, type PostingCatalog } from '../../domain/posting.js';
import { activeSizes, buildItemUnitFactors } from '../../domain/units.js';
import type { PartyType } from '../../generated/prisma/client.js';
import { IST_OFFSET_MS } from '../../lib/http.js';

/** Everything the resolver may match against, loaded for ONE business. */
export type CatalogSnapshot = {
  units: {
    id: string;
    code: string;
    name: string;
    nameHi: string | null;
    aliases: string[];
    /** COUNT units are packages (bori, katta, packet) whose weight depends on the product. */
    kind?: 'MASS' | 'COUNT' | 'VOLUME';
  }[];
  items: {
    id: string;
    name: string;
    nameHi: string | null;
    aliases: string[];
    isActive: boolean;
    baseUnitId: string;
    /** Packaging sizes; a unit may have several (30 and 50 kg bori), one the default. */
    units: { unitId: string; factor: string; isDefault?: boolean; isActive?: boolean }[];
  }[];
  godowns: { id: string; code: string; name: string; nameHi: string | null; isActive: boolean }[];
  parties: { id: string; name: string; type: PartyType; aliases: string[] }[];
};

export type Option = { id: string; label: string };

export type Clarification = {
  field: ClarificationField;
  reason: ClarificationReason;
  /** Which operation of a multi-step command this is about (0-based). */
  operationIndex?: number;
  lineIndex?: number;
  /** Which godown split of the line ("3 bori G2 mein") this is about. */
  allocationIndex?: number;
  /** What the user said, if anything. */
  mention?: string | null;
  /** English explanation for API users; the UI shows its own localized text. */
  message: string;
  options: Option[];
  /** Values for a localized message in the UI. */
  params?: Record<string, string>;
  /**
   * A plan-level question answers several places at once (one package weight for every line of
   * the same goods; one source godown for several sales). The answer is given at
   * operationIndex/lineIndex for each entry.
   */
  appliesTo?: { operationIndex: number; lineIndex: number; party?: string | null }[];
};

export type ResolutionWarning = {
  code:
    | 'PAYMENT_NOT_MENTIONED'
    | 'RATE_UNIT_ASSUMED'
    | 'RATE_UNIT_FROM_COMMAND'
    | 'RATE_FROM_TOTAL'
    | 'UNIT_SIZE_APPLIED'
    | 'UNIT_SIZE_REUSED'
    | 'ITEM_FROM_COMMAND'
    | 'NEW_PARTY'
    | 'TOTAL_MISMATCH'
    | 'PAID_DIFFERS'
    | 'HALF_PAID'
    | 'BACKDATED'
    | 'DUPLICATE_STEP';
  message: string;
  operationIndex?: number;
  lineIndex?: number;
  /** Values for a localized message in the UI. */
  params?: Record<string, string>;
};

export type Answers = z.output<typeof voiceAnswersSchema>;
export type PlanAnswers = z.output<typeof voicePlanAnswersSchema>;

/** Defaults from the screen in use, e.g. the godown being audited. Only fills gaps. */
export type ResolveContext = {
  godownId?: string | undefined;
  /** The command as typed/dictated, to cross-check numbers the AI reports. */
  text?: string | undefined;
  /** How many operations the command has; "aadha" is only unambiguous in a single one. */
  operationCount?: number | undefined;
};

/** "aadha cash aadha udhaar", "आधा पैसा दिया", "half payment": half the bill was paid. */
export function saysHalfPaid(text: string): boolean {
  return /(^|[^\p{L}])(aadha|aadhe|adha|adhe|aadhaa|आधा|आधे|half)(?=$|[^\p{L}])/iu.test(text);
}

/** Every number written in the text (Devanagari digits and thousands commas included). */
export function numbersIn(text: string): Set<string> {
  const ascii = text
    .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
    .replace(/(\d),(?=\d)/g, '$1');
  return new Set([...ascii.matchAll(/\d+(?:\.\d+)?/g)].map((m) => dec(m[0]).toString()));
}

type TransactionKind = 'PURCHASE' | 'SALE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'STOCK_TRANSFER';

export type Resolution =
  | { kind: 'UNSUPPORTED'; message: string }
  | {
      kind: 'TRANSACTION';
      type: TransactionKind;
      /** Complete only when `clarifications` is empty. `partyId` may be "new:<ref>". */
      draft: Record<string, unknown>;
      clarifications: Clarification[];
      warnings: ResolutionWarning[];
    }
  | {
      kind: 'STOCK_COUNT';
      lines: { itemId: string; godownId: string; unitId: string; quantity: string }[];
      clarifications: Clarification[];
    };

/** A party to be created when the user confirms. Never written before that. */
export type NewPartyDraft = { ref: string; name: string; type: PartyType; aliases: string[] };

export type PlanResolution = {
  operations: (Resolution & { index: number; intent: AiOperation['intent'] })[];
  newParties: NewPartyDraft[];
  /** Package sizes used in this command that the product does not have yet (owner may save). */
  newSizes: { itemId: string; unitId: string; factor: string }[];
  question: AiPlan['question'];
  /** All operations' questions, each tagged with its operationIndex. */
  clarifications: Clarification[];
  warnings: ResolutionWarning[];
};

const ROLE: Record<string, PartyType[]> = {
  SALE: ['CUSTOMER', 'BOTH'],
  PURCHASE: ['SUPPLIER', 'BOTH'],
  PAYMENT_IN: ['CUSTOMER', 'BOTH'],
  PAYMENT_OUT: ['SUPPLIER', 'BOTH'],
};
const NEW_ROLE: Record<string, PartyType> = {
  SALE: 'CUSTOMER',
  PAYMENT_IN: 'CUSTOMER',
  PURCHASE: 'SUPPLIER',
  PAYMENT_OUT: 'SUPPLIER',
};

const MODE_OPTIONS: Option[] = [
  { id: 'CASH', label: 'Cash' },
  { id: 'UPI', label: 'UPI' },
  { id: 'BANK', label: 'Bank' },
];

/**
 * State shared by the operations of one command: parties proposed earlier in it, bag sizes
 * and price units stated for a product ("har bori 20 kg", "bori ka price 71") so later
 * operations about the same goods use them too.
 */
export class PlanState {
  readonly newParties: NewPartyDraft[] = [];
  /** itemId:unitId → base units in one such bag, as stated in this command. */
  readonly bagSizes = new Map<string, Dec>();
  /** itemId → the price unit explicitly stated for it in this command. */
  readonly rateUnits = new Map<string, string>();
  /** Products named so far in this command, in order. */
  readonly items: string[] = [];
  /** itemId:unitId → the one package-weight question asked for those goods in this command. */
  readonly sizeQuestions = new Map<string, Clarification>();
  /** Questions that later steps share instead of asking again (e.g. the same unclear product). */
  readonly sharedQuestions = new Map<string, Clarification>();
  /** Sale lines whose source godown was not said, gathered into one question for the plan. */
  readonly saleSources: { operationIndex: number; lineIndex: number; party: string | null }[] = [];
  /** Package sizes used that are not set up for the product: offered to save after posting. */
  readonly newSizes = new Map<string, { itemId: string; unitId: string; factor: string }>();

  /** Adds (or reuses) a proposed party; a name used as both customer and supplier is BOTH. */
  proposeParty(name: string, type: PartyType, alias: string | null): NewPartyDraft {
    const existing = this.newParties.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (existing.type !== type) existing.type = 'BOTH';
      if (alias && !existing.aliases.includes(alias)) existing.aliases.push(alias);
      return existing;
    }
    const draft: NewPartyDraft = {
      ref: `p${this.newParties.length + 1}`,
      name,
      type,
      aliases: alias ? [alias] : [],
    };
    this.newParties.push(draft);
    return draft;
  }
}

/** Resolves a single-operation extraction (the original format). */
export function resolveExtraction(
  extraction: AiExtraction,
  snapshot: CatalogSnapshot,
  answers: Answers = {},
  context: ResolveContext = {},
  plan: PlanState = new PlanState(),
): Resolution {
  const r = new Resolver(snapshot, answers, context, plan, 0);
  const res = resolveOperation(r, extraction);
  askSaleSources(plan, [{ ...res, index: 0, intent: extraction.intent }], snapshot);
  return res;
}

/** Entries may be dated up to this many days back ("kal becha tha"); never in the future. */
export const MAX_DAYS_AGO = 30;

/**
 * A date said in the command beyond "kal"/"parson" (which the AI reliably counts): a calendar
 * date, a weekday, "N din pehle", a month name. Used to notice dates the AI did not count.
 */
export function mentionsDate(text: string): boolean {
  return /(tar[ie]+kh|तारीख|तारिख|\d\s*(st|nd|rd|th)\b|(pichh?le|pichhle|last)\s+(hafte|mahine|week|month|somvaa?r|mangalvaa?r|budhvaa?r|guruvaa?r|shukravaa?r|shanivaa?r|ravivaa?r|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|पिछले\s+(हफ्ते|हफ़्ते|महीने|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)|din\s+pe?hle|दिन\s+पहले|days?\s+ago|hafte\s+pe?hle|हफ्ते\s+पहले|\b(january|february|march|april|june|july|august|september|october|november|december|jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec)\b|जनवरी|फरवरी|मार्च|अप्रैल|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|दिसंबर)/iu.test(
    text,
  );
}

function resolveOperation(r: Resolver, x: AiOperation, now: Date = new Date()): Resolution {
  const res = resolveIntent(r, x);
  if (res.kind !== 'TRANSACTION') return res;
  const days = r.daysAgo(x.daysAgo);
  if (days !== null && days >= 1) {
    const when = new Date(now.getTime() - days * 24 * 3600 * 1000);
    res.draft.occurredAt = when.toISOString();
    // The business day in India, not the UTC calendar date (5½ hours behind).
    const day = new Date(when.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
    res.warnings.push({
      code: 'BACKDATED',
      params: { days: String(days), date: day },
      message: `Recorded ${days} day(s) ago (${day})`,
    });
  }
  return res;
}

function resolveIntent(r: Resolver, x: AiOperation): Resolution {
  switch (x.intent) {
    case 'SALE':
    case 'PURCHASE':
      return r.trade(x.intent, x);
    case 'PAYMENT_IN':
    case 'PAYMENT_OUT':
      return r.payment(x.intent, x);
    case 'STOCK_TRANSFER':
      return r.transfer(x);
    case 'STOCK_COUNT':
      return r.count(x);
    default:
      return {
        kind: 'UNSUPPORTED',
        message:
          'This does not look like a purchase, sale, payment, transfer or stock count. Please rephrase.',
      };
  }
}

/** Normalizes answers in either format to one entry per operation. */
export function answersByOperation(answers: PlanAnswers | Answers | undefined): Answers[] {
  if (!answers) return [];
  return 'operations' in answers ? answers.operations : [answers];
}

/**
 * Resolves every operation of a dictated command, in order. Later operations see what earlier
 * ones established (new parties, bag sizes, price units). Nothing is written.
 */
export function resolvePlan(
  aiPlan: AiPlan | AiExtraction,
  snapshot: CatalogSnapshot,
  answers?: PlanAnswers | Answers,
  context: ResolveContext = {},
): PlanResolution {
  const plan = toAiPlan(aiPlan);
  const byOp = answersByOperation(answers);
  const state = new PlanState();
  const operations = plan.operations.map((op, index) => {
    const r = new Resolver(
      snapshot,
      byOp[index] ?? {},
      { ...context, operationCount: plan.operations.length },
      state,
      index,
    );
    return { ...resolveOperation(r, op), index, intent: op.intent };
  });
  askSaleSources(state, operations, snapshot);
  const clarifications = operations.flatMap((o) =>
    'clarifications' in o ? o.clarifications.map((c) => ({ ...c, operationIndex: o.index })) : [],
  );
  // The same entry twice in one command is usually a repeated sentence: flag it, never drop it.
  const seen = new Map<string, number>();
  for (const o of operations) {
    if (o.kind !== 'TRANSACTION' || o.clarifications.length > 0) continue;
    const key = JSON.stringify({ type: o.type, draft: o.draft });
    const first = seen.get(key);
    if (first === undefined) seen.set(key, o.index);
    else
      o.warnings.push({
        code: 'DUPLICATE_STEP',
        params: { step: String(first + 1) },
        message: `Same as step ${first + 1}: remove one if it was said twice by mistake`,
      });
  }
  const warnings = operations.flatMap((o) =>
    o.kind === 'TRANSACTION' ? o.warnings.map((w) => ({ ...w, operationIndex: o.index })) : [],
  );
  // Only parties still referenced by an operation are proposed.
  const used = new Set(
    operations.flatMap((o) =>
      o.kind === 'TRANSACTION' && typeof o.draft.partyId === 'string' ? [o.draft.partyId] : [],
    ),
  );
  return {
    operations,
    newParties: state.newParties.filter((p) => used.has(`${NEW_PARTY_REF_PREFIX}${p.ref}`)),
    newSizes: [...state.newSizes.values()],
    question: plan.question,
    clarifications,
    warnings,
  };
}

/**
 * Sales whose source godown was not said. One sale: the usual "which godown?" per line. Several
 * sales: ONE question for all of them ("Advik aur Akshat ki sales ek hi godown se hongi ya
 * alag-alag?"), answered per sale at each `appliesTo` entry. Never guessed, even when the same
 * command bought the goods into a godown.
 */
function askSaleSources(
  state: PlanState,
  operations: PlanResolution['operations'],
  snapshot: CatalogSnapshot,
) {
  const missing = state.saleSources;
  if (missing.length === 0) return;
  const godowns = snapshot.godowns.filter((g) => g.isActive);
  const options = godowns.map((g) => ({ id: g.id, label: `${g.code} · ${g.name}` }));
  const askIn = (operationIndex: number, c: Clarification) => {
    const o = operations[operationIndex];
    if (o && 'clarifications' in o) o.clarifications.push(c);
  };
  const sales = new Set(missing.map((m) => m.operationIndex));
  if (sales.size === 1) {
    for (const m of missing)
      askIn(m.operationIndex, {
        field: 'godown',
        reason: 'MISSING',
        lineIndex: m.lineIndex,
        mention: null,
        message: 'Which godown?',
        options,
      });
    return;
  }
  const first = missing[0]!;
  const parties = [...sales].map((i) => missing.find((m) => m.operationIndex === i)!.party ?? '');
  askIn(first.operationIndex, {
    field: 'godown',
    reason: 'MISSING',
    lineIndex: first.lineIndex,
    mention: null,
    message: `Will the sales to ${parties.filter(Boolean).join(' and ') || 'these customers'} go from one godown or different godowns? Which godown(s)?`,
    options,
    params: { parties: parties.join('|'), count: String(sales.size) },
    appliesTo: missing.map((m) => ({ ...m })),
  });
}

/** A spoken number only if it is more than zero: "0 bori" or "₹0" is not an answer. */
const positive = (value: string | null | undefined): string | null =>
  value && /^\d+(\.\d+)?$/.test(value) && dec(value).gt(0) ? value : null;

type Item = CatalogSnapshot['items'][number];
type QuantityAndUnit = {
  quantity: Dec;
  unitId: string;
  /** Base units per one `unitId` for these goods, when not the configured size. */
  unitSize: Dec | null;
};

class Resolver {
  readonly clarifications: Clarification[] = [];
  readonly warnings: ResolutionWarning[] = [];
  private readonly items;
  private readonly units;
  private readonly godowns;

  constructor(
    private readonly s: CatalogSnapshot,
    private readonly answers: Answers,
    private readonly context: ResolveContext,
    private readonly plan: PlanState,
    private readonly operationIndex: number,
  ) {
    this.items = s.items.filter((i) => i.isActive);
    this.units = s.units;
    this.godowns = s.godowns.filter((g) => g.isActive);
  }

  /**
   * Days before today this operation happened, or null after asking: a date further back than
   * MAX_DAYS_AGO, or one that was said but not understood, is never silently recorded as today.
   */
  daysAgo(spoken: string | null): number | null {
    const answered = this.answers.daysAgo;
    const days = Number(answered ?? spoken ?? 0);
    if (days > MAX_DAYS_AGO) {
      this.ask({
        field: 'date',
        reason: 'TOO_OLD',
        message: `${days} days ago is too far back for a voice entry (up to ${MAX_DAYS_AGO}); how many days ago was it?`,
        params: { days: String(days), max: String(MAX_DAYS_AGO) },
      });
      return null;
    }
    if (
      answered === undefined &&
      spoken === null &&
      this.context.text &&
      mentionsDate(this.context.text)
    ) {
      this.ask({
        field: 'date',
        reason: 'MISSING',
        message: 'A date was said but not understood; how many days ago was it? (0 = today)',
        params: { max: String(MAX_DAYS_AGO) },
      });
      return null;
    }
    return days;
  }

  private ask(c: Omit<Clarification, 'options'> & { options?: Option[] }) {
    this.clarifications.push({ ...c, options: c.options ?? [] });
  }

  private lineAnswer(i: number) {
    return this.answers.lines?.[i] ?? {};
  }

  private unitCode(unitId: string) {
    return this.units.find((u) => u.id === unitId)?.code ?? '';
  }

  // ───────────── entity resolution ─────────────

  private pick<T extends { id: string }>(
    field: ClarificationField,
    mention: string | null,
    match: (m: string) => MatchResult,
    all: T[],
    label: (t: T) => string,
    lineIndex?: number,
    allocationIndex?: number,
  ): T | null {
    if (!mention) {
      this.ask({
        field,
        reason: 'MISSING',
        lineIndex,
        allocationIndex,
        mention,
        message: `Which ${field}?`,
        options: all.map((t) => ({ id: t.id, label: label(t) })),
      });
      return null;
    }
    const m = match(mention);
    if (m.kind === 'unique') return all.find((t) => t.id === m.id) ?? null;
    // Weak matches are never picked, but are listed first so the right one is easy to choose.
    const rank = (t: T) => {
      const i = m.kind === 'none' ? (m.suggestions ?? []).indexOf(t.id) : -1;
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    const shown =
      m.kind === 'ambiguous'
        ? all.filter((t) => m.ids.includes(t.id))
        : [...all].sort((a, b) => rank(a) - rank(b));
    this.ask({
      field,
      reason: m.kind === 'ambiguous' ? 'AMBIGUOUS' : 'NOT_FOUND',
      lineIndex,
      allocationIndex,
      mention,
      message:
        m.kind === 'ambiguous'
          ? `"${mention}" matches more than one ${field}`
          : `No ${field} called "${mention}"`,
      options: shown.map((t) => ({ id: t.id, label: label(t) })),
    });
    return null;
  }

  private byId<T extends { id: string }>(list: T[], id: string | undefined): T | null {
    return id ? (list.find((t) => t.id === id) ?? null) : null;
  }

  /**
   * The party for this operation: an existing one when the name matches confidently, a new one
   * (created only on confirmation) when the name matches nobody, and a question otherwise.
   * Returns the id to post with: an existing id, or "new:<ref>".
   */
  party(type: string, spoken: string | null, required: boolean): { id: string } | null {
    const answered = this.byId(this.s.parties, this.answers.partyId);
    if (answered) return answered;
    // "Ek walk-in customer ko … cash mila": nobody in particular, never a new party.
    const mention = spoken && isWalkInCustomer(spoken) ? null : spoken;
    const roles = ROLE[type] ?? [];
    const newRole = NEW_ROLE[type] ?? 'CUSTOMER';
    if (this.answers.newParty && mention) {
      const proposed = partyNameFromMention(mention);
      const chosen = this.answers.newPartyName ?? this.freeName(proposed.name, newRole);
      if (this.nameTaken(chosen)) {
        // Party names are unique: never create a second "Ramesh Kirana".
        const suggestion = this.freeName(chosen, newRole);
        this.ask({
          field: 'party',
          reason: 'NAME_TAKEN',
          mention,
          message: `A party called "${chosen}" already exists; choose a different name`,
          options: [{ id: NEW_PARTY_OPTION, label: suggestion }],
          params: { name: chosen },
        });
        return null;
      }
      return this.newParty(chosen, newRole, proposed.alias);
    }
    if (!mention && !required) return null;

    const preferred = this.s.parties.filter((p) => roles.includes(p.type));
    const others = this.s.parties.filter((p) => !roles.includes(p.type));
    const candidates = (list: typeof preferred): Candidate[] =>
      list.map((p) => ({ id: p.id, names: [p.name, ...p.aliases] }));
    const label = (p: (typeof preferred)[number]) => p.name;

    if (!mention) {
      this.ask({
        field: 'party',
        reason: 'MISSING',
        mention,
        message: 'Which party?',
        options: preferred.map((p) => ({ id: p.id, label: label(p) })),
      });
      return null;
    }

    const proposed = partyNameFromMention(mention);
    const newOption: Option = {
      id: NEW_PARTY_OPTION,
      label: this.freeName(proposed.name, newRole),
    };

    // A name the AI reports but that was not said (garbled or invented) is never used as is.
    if (this.context.text && !mentionedIn(mention, this.context.text)) {
      // The full name of a party may still be in what was said: use it when only one is.
      const text = this.context.text;
      const said = (list: typeof preferred) =>
        list.filter((p) => p.name.trim().split(/\s+/).length > 1 && mentionedIn(p.name, text));
      const inText = said(preferred);
      if (inText.length === 1) return inText[0]!;
      // Payments may come from any party (as below).
      const isPayment = type === 'PAYMENT_IN' || type === 'PAYMENT_OUT';
      const anyRole = isPayment && inText.length === 0 ? said(others) : [];
      if (anyRole.length === 1) return anyRole[0]!;
      this.ask({
        field: 'party',
        reason: 'NOT_FOUND',
        mention,
        message: `The party name was not clearly heard ("${mention}")`,
        options: [
          ...inText.map((p) => ({ id: p.id, label: label(p) })),
          newOption,
          ...preferred
            .filter((p) => !inText.includes(p))
            .map((p) => ({ id: p.id, label: label(p) })),
        ],
        params: { name: proposed.name },
      });
      return null;
    }
    const isPayment = type === 'PAYMENT_IN' || type === 'PAYMENT_OUT';

    const m = matchPartyName(mention, candidates(preferred));
    if (m.kind === 'unique') return preferred.find((p) => p.id === m.id)!;
    if (m.kind === 'ambiguous') {
      this.ask({
        field: 'party',
        reason: 'AMBIGUOUS',
        mention,
        message: `"${mention}" matches more than one party`,
        options: [
          ...preferred
            .filter((p) => m.ids.includes(p.id))
            .map((p) => ({ id: p.id, label: label(p) })),
          newOption,
        ],
        params: { name: proposed.name },
      });
      return null;
    }

    // Someone proposed earlier in this same command ("Advik ko becha … Advik ne paise diye").
    const earlier = matchPartyName(
      mention,
      this.plan.newParties.map((p) => ({ id: p.ref, names: [p.name, ...p.aliases] })),
    );
    if (earlier.kind === 'unique') {
      const draft = this.plan.newParties.find((p) => p.ref === earlier.id)!;
      return this.newParty(draft.name, newRole, proposed.alias);
    }

    // Payments may come from any party: a confident match with another role is fine.
    const other = matchPartyName(mention, candidates(others));
    if (isPayment && other.kind === 'unique') return others.find((p) => p.id === other.id)!;
    if (isPayment && other.kind === 'ambiguous') {
      this.ask({
        field: 'party',
        reason: 'AMBIGUOUS',
        mention,
        message: `"${mention}" matches more than one party`,
        options: [
          ...others
            .filter((p) => other.ids.includes(p.id))
            .map((p) => ({ id: p.id, label: label(p) })),
          newOption,
        ],
        params: { name: proposed.name },
      });
      return null;
    }

    const suggested = m.suggestions ?? [];
    if (suggested.length > 0 || other.kind !== 'none') {
      const otherNames = this.s.parties
        .filter((p) =>
          other.kind === 'unique'
            ? p.id === other.id
            : other.kind === 'ambiguous'
              ? other.ids.includes(p.id)
              : false,
        )
        .map((p) => p.name);
      const rank = (id: string) => {
        const i = suggested.indexOf(id);
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      };
      this.ask({
        field: 'party',
        reason: suggested.length > 0 ? 'NOT_FOUND' : 'OTHER_ROLE',
        mention,
        message:
          suggested.length > 0
            ? `No party called "${mention}"; similar names exist`
            : `"${mention}" is set up with another role (${otherNames.join(', ')})`,
        options: [
          newOption,
          ...[...preferred]
            .sort((a, b) => rank(a.id) - rank(b.id))
            .map((p) => ({ id: p.id, label: label(p) })),
        ],
        params: { name: proposed.name, other: otherNames.join(', ') },
      });
      return null;
    }

    // Nobody by that name: propose a new party. It is shown in the preview and only
    // created when the user confirms.
    return this.newParty(this.freeName(proposed.name, newRole), newRole, proposed.alias);
  }

  private nameTaken(name: string): boolean {
    const n = name.trim().toLowerCase();
    return this.s.parties.some((p) => p.name.toLowerCase() === n);
  }

  /** The name itself if free; otherwise with the role added: "Ramesh Kirana (Supplier)". */
  private freeName(name: string, role: PartyType): string {
    if (!this.nameTaken(name)) return name;
    const label = role === 'SUPPLIER' ? 'Supplier' : role === 'CUSTOMER' ? 'Customer' : 'Party';
    for (let n = 1; n < 50; n++) {
      const candidate = n === 1 ? `${name} (${label})` : `${name} (${label} ${n})`;
      if (!this.nameTaken(candidate)) return candidate;
    }
    return `${name} (${label} ${Date.now()})`;
  }

  private newParty(name: string, type: PartyType, alias: string | null): { id: string } {
    const draft = this.plan.proposeParty(name, type, alias);
    this.warnings.push({
      code: 'NEW_PARTY',
      params: { name: draft.name, type },
      message: `"${draft.name}" is not in your parties; it will be added as a new ${type.toLowerCase()} when you confirm`,
    });
    return { id: `${NEW_PARTY_REF_PREFIX}${draft.ref}` };
  }

  item(line: AiLine, i: number) {
    const found = this.findItem(line, i);
    if (found && !this.plan.items.includes(found.id)) this.plan.items.push(found.id);
    return found;
  }

  private findItem(line: AiLine, i: number) {
    const answered = this.byId(this.items, this.lineAnswer(i).itemId);
    if (answered) return answered;
    // "Phir Saraswati Kirana ko 1 bori becho": no product named, but only one product has
    // been talked about in this command, so it is that one (shown as a note in the preview).
    if (!line.item && this.plan.items.length === 1) {
      const only = this.byId(this.items, this.plan.items[0]);
      if (only) {
        this.warnings.push({
          code: 'ITEM_FROM_COMMAND',
          lineIndex: i,
          params: { item: only.name },
          message: `Product not named; ${only.name} from earlier in this command`,
        });
        return only;
      }
    }
    const candidates = this.items.map((it) => ({
      id: it.id,
      names: [it.name, it.nameHi, ...it.aliases],
    }));
    // Hindi inflects nouns: "chane ki kharidi" / "चने" is चना / chana.
    const matchItem = (m: string): MatchResult => {
      const direct = matchByName(m, candidates);
      if (direct.kind === 'ambiguous') {
        // "chawal" is the product named Chawal, not Basmati Chawal (which only has it as an
        // alias): a product whose own name is what was said wins.
        const said = normalizeForMatch(m);
        const named = this.items.filter(
          (it) =>
            direct.ids.includes(it.id) &&
            [it.name, it.nameHi].some((n) => n && normalizeForMatch(n) === said),
        );
        if (named.length === 1) return { kind: 'unique', id: named[0]!.id };
      }
      if (direct.kind !== 'none') return direct;
      const base = nounBaseForm(m);
      return base === m ? direct : matchByName(base, candidates);
    };
    // The same unclear product in several steps is asked about once for all of them.
    const key = line.item ? `item:${normalizeForMatch(line.item)}` : null;
    const asked = key ? this.plan.sharedQuestions.get(key) : undefined;
    if (asked && matchItem(line.item!).kind !== 'unique') {
      asked.appliesTo ??= [{ operationIndex: asked.operationIndex!, lineIndex: asked.lineIndex! }];
      asked.appliesTo.push({ operationIndex: this.operationIndex, lineIndex: i });
      return null;
    }
    const before = this.clarifications.length;
    const found = this.pick('item', line.item, matchItem, this.items, (it) => it.name, i);
    const question = this.clarifications[before];
    if (!found && key && question?.field === 'item') {
      question.operationIndex = this.operationIndex;
      this.plan.sharedQuestions.set(key, question);
    }
    return found;
  }

  godown(
    mention: string | null,
    field: 'godown' | 'toGodown',
    answered: string | undefined,
    i: number,
    allocationIndex?: number,
  ) {
    return (
      this.byId(this.godowns, answered) ??
      this.pick(
        field,
        mention,
        (m) => matchGodown(m, this.godowns),
        this.godowns,
        (g) => `${g.code} · ${g.name}`,
        i,
        allocationIndex,
      )
    );
  }

  private unitByMention(mention: string) {
    const m = matchByName(
      mention,
      this.units.map((u) => ({ id: u.id, names: [u.code, u.name, u.nameHi, ...u.aliases] })),
    );
    return m.kind === 'unique' ? this.units.find((u) => u.id === m.id)! : null;
  }

  private itemUnitOptions(item: Item, first?: string): Option[] {
    const unitIds = [
      ...new Set(item.units.filter((u) => u.isActive !== false).map((u) => u.unitId)),
    ];
    const options = unitIds.map((id) => ({ id, label: this.unitCode(id) }));
    if (first && !options.some((o) => o.id === first))
      options.unshift({ id: first, label: this.unitCode(first) });
    return options.sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0));
  }

  /** The default (or only) set-up size of a unit for this product. */
  private factor(item: Item, unitId: string): Dec | null {
    const f = activeSizes(item.units, unitId)[0]?.factor;
    return f ? dec(f) : null;
  }

  /**
   * The line's quantity and unit, exactly as spoken. When the speaker states a bag size
   * ("har bori 20 kg") that differs from the product's usual one, the line keeps its bori and
   * carries that size, so stock (5 × 20 kg) and a price per bori (5 × ₹71) are both right.
   * A size stated earlier in the same command applies to later lines about the same bags.
   */
  quantityAndUnit(item: Item, line: AiLine, i: number): QuantityAndUnit | null {
    const ans = this.lineAnswer(i);
    const allocated = line.allocations?.length
      ? sum(line.allocations.flatMap((a) => (a.quantity ? [dec(a.quantity)] : [])))
      : null;
    const quantityText = positive(
      ans.quantity ?? line.quantity ?? (allocated?.gt(0) ? allocated.toString() : null),
    );
    if (!quantityText)
      this.ask({ field: 'quantity', reason: 'MISSING', lineIndex: i, message: 'How much?' });

    let unitId = ans.unitId ?? null;
    if (!unitId) {
      if (!line.unit) {
        this.ask({
          field: 'unit',
          reason: 'MISSING',
          lineIndex: i,
          message: 'Which unit?',
          options: this.itemUnitOptions(item),
        });
        return null;
      }
      const unit = this.unitByMention(line.unit);
      if (!unit) {
        this.ask({
          field: 'unit',
          reason: 'NOT_FOUND',
          lineIndex: i,
          mention: line.unit,
          message: `Unknown unit "${line.unit}"`,
          options: this.itemUnitOptions(item),
        });
        return null;
      }
      unitId = unit.id;
    }
    if (!quantityText) return null;
    const quantity = dec(quantityText);
    const unitCode = this.unitCode(unitId);
    const bagKey = `${item.id}:${unitId}`;
    const isBase = unitId === item.baseUnitId;
    // Set-up sizes of this package for this product, default first (none for the base unit).
    const sizes = isBase ? [] : activeSizes(item.units, unitId).map((u) => dec(u.factor));
    const configured = isBase ? dec(1) : (sizes[0] ?? null);

    // The size of one package: said for this line ("is baar 40 kilo ki bori"), answered, or
    // already established for the same goods earlier in this command.
    let size: Dec | null = null;
    let source: 'stated' | 'answered' | 'shared' | null = null;
    if (!isBase && !ans.unitId && line.unitSize?.quantity && line.unitSize.unit) {
      const sizeUnit = this.unitByMention(line.unitSize.unit);
      const sizeFactor = sizeUnit
        ? sizeUnit.id === item.baseUnitId
          ? dec(1)
          : this.factor(item, sizeUnit.id)
        : null;
      if (sizeFactor) {
        size = dec(line.unitSize.quantity).times(sizeFactor);
        source = 'stated';
      }
    }
    if (!isBase && !size && positive(ans.unitSize)) {
      size = dec(ans.unitSize!);
      source = 'answered';
    }
    if (!isBase && !size && !ans.unitId) {
      size = this.plan.bagSizes.get(bagKey) ?? null;
      if (size) source = 'shared';
    }

    if (size) {
      // Later lines about the same goods use the same size unless they name their own.
      if (source !== 'shared') this.plan.bagSizes.set(bagKey, size);
      const base = quantity.times(size);
      if (!roundQty(base).eq(base) || !roundQty(size).eq(size)) {
        this.ask({
          field: 'quantity',
          reason: 'NOT_EXACT',
          lineIndex: i,
          message: 'Quantity cannot be converted exactly',
        });
        return null;
      }
      if (sizes.length === 0)
        this.plan.newSizes.set(bagKey, { itemId: item.id, unitId, factor: size.toString() });
      if (configured && configured.eq(size)) return { quantity, unitId, unitSize: null };
      // A set-up size other than the default (the 30 kg bori, not the usual 50) needs no warning.
      if (sizes.some((s) => s.eq(size))) return { quantity, unitId, unitSize: size };
      this.warnings.push({
        code: source === 'shared' ? 'UNIT_SIZE_REUSED' : 'UNIT_SIZE_APPLIED',
        lineIndex: i,
        params: {
          quantity: quantityText,
          unit: unitCode,
          size: size.toString(),
          base: base.toString(),
          usual: configured?.toString() ?? '',
        },
        message: `${quantityText} ${unitCode} × ${size.toString()} = ${base.toString()} (base unit)${
          configured ? `; the usual ${unitCode} for ${item.name} is ${configured.toString()}` : ''
        }`,
      });
      return { quantity, unitId, unitSize: size };
    }

    if (sizes.length === 1 || isBase) return { quantity, unitId, unitSize: null };

    // A package (bori, katta, packet) whose weight is not known for this product, or that has
    // several set-up sizes: ask once for these goods, however many steps mention them.
    const isPackage = this.units.find((u) => u.id === unitId)?.kind !== 'MASS';
    if (sizes.length > 1 || isPackage) {
      const asked = this.plan.sizeQuestions.get(bagKey);
      if (asked) {
        asked.appliesTo!.push({ operationIndex: this.operationIndex, lineIndex: i });
        return null;
      }
      const baseCode = this.unitCode(item.baseUnitId);
      const params = {
        unit: unitCode,
        item: item.name,
        itemHi: item.nameHi ?? item.name,
        base: baseCode,
        sizes: sizes.map((s) => s.toString()).join(', '),
      };
      const question: Clarification =
        sizes.length > 1
          ? {
              field: 'unitSize',
              reason: 'AMBIGUOUS',
              lineIndex: i,
              mention: line.unit,
              message: `Which ${unitCode} of ${item.name}: ${params.sizes} ${baseCode}?`,
              options: sizes.map((s) => ({
                id: s.toString(),
                label: `${s.toString()} ${baseCode}`,
              })),
              params,
              appliesTo: [{ operationIndex: this.operationIndex, lineIndex: i }],
            }
          : {
              field: 'unitSize',
              reason: 'MISSING',
              lineIndex: i,
              mention: line.unit,
              message: `How many ${baseCode} in one ${unitCode} of ${item.name}?`,
              options: [],
              params,
              appliesTo: [{ operationIndex: this.operationIndex, lineIndex: i }],
            };
      this.clarifications.push(question);
      this.plan.sizeQuestions.set(bagKey, question);
      return null;
    }

    this.ask({
      field: 'unit',
      reason: 'NOT_CONFIGURED',
      lineIndex: i,
      mention: line.unit,
      message: `"${line.unit ?? 'unit'}" is not set up for ${item.name}`,
      options: this.itemUnitOptions(item),
    });
    return null;
  }

  /**
   * Rate as spoken, or derived exactly from a stated amount; never invented. The price unit
   * must be known: said with the price, said for this product earlier in the command, or the
   * base unit (kg) the quantity was spoken in. Otherwise the user is asked.
   */
  rate(
    item: Item,
    line: AiLine,
    i: number,
    qu: QuantityAndUnit,
    statedAmount: string | null,
  ): { rate: string; rateUnitId: string } | null {
    const ans = this.lineAnswer(i);
    const rateText = positive(ans.rate ?? line.rate);
    if (rateText) {
      let rateUnitId = ans.rateUnitId ?? null;
      if (!rateUnitId && line.rateUnit) {
        const u = this.unitByMention(line.rateUnit);
        const usable =
          u && (u.id === item.baseUnitId || u.id === qu.unitId || this.factor(item, u.id) !== null);
        if (!u || !usable) {
          this.ask({
            field: 'rate',
            reason: 'NOT_CONFIGURED',
            lineIndex: i,
            mention: line.rateUnit,
            message: `Price unit "${line.rateUnit}" is not set up for ${item.name}`,
            options: this.itemUnitOptions(item, qu.unitId),
          });
          return null;
        }
        rateUnitId = u.id;
        this.plan.rateUnits.set(item.id, u.id);
      }
      if (!rateUnitId) {
        const fromCommand = this.plan.rateUnits.get(item.id);
        // Typed in answer to "what is the rate per <unit>?": that unit.
        const answeredPerSpokenUnit = Boolean(ans.rate) && !line.rateUnit;
        if (qu.unitId === item.baseUnitId || answeredPerSpokenUnit) {
          rateUnitId = qu.unitId;
        } else if (fromCommand) {
          rateUnitId = fromCommand;
          this.warnings.push({
            code: 'RATE_UNIT_FROM_COMMAND',
            lineIndex: i,
            params: { unit: this.unitCode(fromCommand) },
            message: `Price taken as per ${this.unitCode(fromCommand)}, as said earlier for ${item.name}`,
          });
        } else {
          this.ask({
            field: 'rate',
            reason: 'AMBIGUOUS',
            lineIndex: i,
            mention: rateText,
            message: `Is ₹${rateText} per ${this.unitCode(qu.unitId)} or per another unit?`,
            options: this.itemUnitOptions(item, qu.unitId),
            params: { rate: rateText },
          });
          return null;
        }
      }
      // A price per bag of a resized bag is only meaningful for that same bag.
      if (
        rateUnitId !== qu.unitId &&
        rateUnitId !== item.baseUnitId &&
        !this.factor(item, rateUnitId)
      ) {
        this.ask({
          field: 'rate',
          reason: 'NOT_CONFIGURED',
          lineIndex: i,
          message: `Price unit is not set up for ${item.name}`,
          options: this.itemUnitOptions(item, qu.unitId),
        });
        return null;
      }
      return { rate: rateText, rateUnitId };
    }

    if (statedAmount) {
      const amount = dec(statedAmount);
      const perUnit = amount.div(qu.quantity);
      if (roundMoney(perUnit).eq(perUnit)) {
        const unitCode = this.unitCode(qu.unitId);
        this.warnings.push({
          code: 'RATE_FROM_TOTAL',
          lineIndex: i,
          params: { rate: perUnit.toFixed(2), unit: unitCode, amount: amount.toFixed(2) },
          message: `Rate ₹${perUnit.toString()} per ${unitCode} from the stated amount ₹${amount.toString()}`,
        });
        return { rate: perUnit.toString(), rateUnitId: qu.unitId };
      }
      this.ask({
        field: 'rate',
        reason: 'NOT_EXACT',
        lineIndex: i,
        message: 'The amount does not divide evenly; say the rate',
      });
      return null;
    }
    this.ask({
      field: 'rate',
      reason: 'MISSING',
      lineIndex: i,
      message: `What is the rate per ${this.unitCode(qu.unitId)}?`,
      params: { unit: this.unitCode(qu.unitId) },
    });
    return null;
  }

  private fallbackGodown(lines: AiLine[]) {
    return lines.find((l) => l.godown)?.godown ?? null;
  }

  /**
   * Where a line's goods go (purchase) or come from (sale): one godown, or a split across
   * godowns that must add up to the line's quantity.
   */
  private destinations(
    line: AiLine,
    i: number,
    fallback: string | null,
    quantity: Dec | null,
    type?: 'SALE' | 'PURCHASE',
    x?: AiOperation,
  ): { godownId: string; quantity: Dec | null }[] | null {
    const ans = this.lineAnswer(i);
    const splits = line.allocations ?? [];
    if (splits.length === 0 && type === 'SALE' && !line.godown && !fallback && !ans.godownId) {
      // Where a sale's goods come from is asked once for the whole command (see resolvePlan):
      // stock bought into a godown in the same command does not mean it is sold from there.
      this.plan.saleSources.push({
        operationIndex: this.operationIndex,
        lineIndex: i,
        party: x?.party ?? null,
      });
      return null;
    }
    if (splits.length === 0) {
      const godown = this.godown(line.godown ?? fallback, 'godown', ans.godownId, i);
      return godown ? [{ godownId: godown.id, quantity: null }] : null;
    }
    // The AI must not "fix" a split by changing the total ("10 bori … 6 + 6" → 12). A total
    // that was never said, equal to the split, is confirmed with the user instead.
    const said = this.context.text ? numbersIn(this.context.text) : null;
    const splitSum = sum(splits.flatMap((a) => (positive(a.quantity) ? [dec(a.quantity!)] : [])));
    if (
      said &&
      !ans.quantity &&
      quantity &&
      quantity.eq(splitSum) &&
      !said.has(quantity.toString())
    ) {
      this.ask({
        field: 'allocation',
        reason: 'MISMATCH',
        lineIndex: i,
        message: `The godown split adds up to ${splitSum.toString()}; what was the total quantity?`,
        params: { allocated: splitSum.toString(), quantity: '?' },
      });
      return null;
    }
    const resolved = splits.map((a, j) =>
      this.godown(a.godown, 'godown', ans.allocations?.[j]?.godownId, i, j),
    );
    const parts = splits.map((a) => (a.quantity ? dec(a.quantity) : null));
    if (parts.some((p) => !p || p.lte(0))) {
      this.ask({
        field: 'allocation',
        reason: 'MISSING',
        lineIndex: i,
        message: 'How much went to each godown?',
      });
      return null;
    }
    const allocated = sum(parts as Dec[]);
    const result = resolved.map((g, j) => ({ godownId: g?.id ?? '', quantity: parts[j]! }));
    if (quantity && allocated.lt(quantity)) {
      // "5 bori … 2 First Godown, 2 Second Godown": ask where the remaining 1 bori goes.
      const remaining = quantity.minus(allocated);
      const to = this.byId(this.godowns, ans.remainderGodownId);
      if (!to) {
        this.ask({
          field: 'allocation',
          reason: 'MISMATCH',
          lineIndex: i,
          message: `Only ${allocated.toString()} of ${quantity.toString()} were given a godown; where do the remaining ${remaining.toString()} go?`,
          params: {
            allocated: allocated.toString(),
            quantity: quantity.toString(),
            remaining: remaining.toString(),
          },
          options: this.godowns.map((g) => ({ id: g.id, label: `${g.code} · ${g.name}` })),
        });
        return null;
      }
      const same = result.find((r) => r.godownId === to.id);
      if (same) same.quantity = same.quantity.plus(remaining);
      else result.push({ godownId: to.id, quantity: remaining });
    } else if (quantity && !allocated.eq(quantity)) {
      this.ask({
        field: 'allocation',
        reason: 'MISMATCH',
        lineIndex: i,
        message: `The godown split adds up to ${allocated.toString()}, not ${quantity.toString()}`,
        params: { allocated: allocated.toString(), quantity: quantity.toString() },
      });
      return null;
    }
    if (resolved.some((g) => !g)) return null;
    return result;
  }

  /**
   * Bill total from the posting engine itself (line pricing and rounding), before payment is
   * known. A placeholder party keeps the engine's udhaar rule from rejecting the partial draft;
   * it never leaves this function.
   */
  private planTotal(draft: Record<string, unknown>): Dec | null {
    const TOTAL_ONLY = '__total_only__';
    const parsed = postTransactionInputSchema.safeParse({
      ...draft,
      partyId: TOTAL_ONLY,
      payment: undefined,
    });
    if (!parsed.success) return null;
    const catalog: PostingCatalog = {
      items: new Map(
        this.s.items.map((i) => [i.id, { ...buildItemUnitFactors(i), isActive: i.isActive }]),
      ),
      godownIds: new Set(this.godowns.map((g) => g.id)),
      parties: new Map([[TOTAL_ONLY, { id: TOTAL_ONLY, name: TOTAL_ONLY, type: 'BOTH' as const }]]),
    };
    try {
      return buildPostingPlan(parsed.data, catalog).totalAmount;
    } catch {
      return null;
    }
  }

  private paymentMode(spoken: PaymentModeInput | null): PaymentModeInput | null {
    const mode = this.answers.paymentMode ?? spoken;
    if (!mode)
      this.ask({
        field: 'paymentMode',
        reason: 'MISSING',
        message: 'Cash, UPI or bank?',
        options: MODE_OPTIONS,
      });
    return mode ?? null;
  }

  // ───────────── intents ─────────────

  trade(type: 'SALE' | 'PURCHASE', x: AiOperation): Resolution {
    if (x.lines.length === 0) {
      this.ask({
        field: 'item',
        reason: 'MISSING',
        message: 'Which product?',
        options: this.items.map((i) => ({ id: i.id, label: i.name })),
      });
    }
    const fallback = this.fallbackGodown(x.lines);
    const lines = x.lines.flatMap((line, i) => {
      const item = this.item(line, i);
      const quantityHint = this.lineAnswer(i).quantity ?? line.quantity;
      if (!item) {
        this.destinations(line, i, fallback, quantityHint ? dec(quantityHint) : null, type, x);
        return [null];
      }
      const qu = this.quantityAndUnit(item, line, i);
      const where = this.destinations(line, i, fallback, qu?.quantity ?? null, type, x);
      if (!qu) return [null];
      const statedAmount =
        positive(line.amount) ?? (x.lines.length === 1 ? positive(x.totalAmount) : null);
      const rate = this.rate(item, line, i, qu, statedAmount);
      if (!rate || !where) return [null];
      return where.map((w) => ({
        itemId: item.id,
        godownId: w.godownId,
        quantity: (w.quantity ?? qu.quantity).toString(),
        unitId: qu.unitId,
        ...(qu.unitSize && { unitSize: qu.unitSize.toString() }),
        ...rate,
      }));
    });

    const status = x.payment.status;
    const fullyPaid = status === 'FULL';
    const party = this.party(type, x.party, !(type === 'SALE' && fullyPaid));
    const draft: Record<string, unknown> = { type, lines, ...(party && { partyId: party.id }) };

    const total = this.clarifications.length === 0 ? this.planTotal(draft) : null;
    if (this.answers.paymentAmount || status === 'PARTIAL') {
      let amount = positive(this.answers.paymentAmount ?? x.payment.amount);
      if (
        !amount &&
        total &&
        this.context.operationCount === 1 &&
        this.context.text &&
        saysHalfPaid(this.context.text)
      ) {
        amount = total.div(2).toFixed(2);
        this.warnings.push({
          code: 'HALF_PAID',
          params: { paid: amount, total: total.toFixed(2) },
          message: `Half paid: Rs ${amount} of Rs ${total.toFixed(2)}; the rest is on credit`,
        });
      }
      if (!amount)
        this.ask({ field: 'paymentAmount', reason: 'MISSING', message: 'How much was paid?' });
      const mode = this.paymentMode(x.payment.mode);
      if (amount && total && dec(amount).gt(total)) {
        // More than the bill: change given back, or an advance? Ask; never drop money silently.
        this.ask({
          field: 'paymentAmount',
          reason: 'NOT_EXACT',
          message: `Rs ${amount} paid but the bill is Rs ${total.toFixed(2)}; how much should be recorded?`,
          params: { paid: amount, total: total.toFixed(2) },
        });
      } else if (amount && mode) draft.payment = { amount, mode };
    } else if (fullyPaid) {
      const mode = this.paymentMode(x.payment.mode);
      if (total && mode) draft.payment = { amount: total.toFixed(2), mode };
      const said = positive(x.payment.amount);
      if (total && said && !dec(said).eq(total)) {
        this.warnings.push({
          code: 'PAID_DIFFERS',
          params: { said: dec(said).toFixed(2), total: total.toFixed(2) },
          message: `Paid in full: Rs ${total.toFixed(2)} recorded; Rs ${said} was said`,
        });
      }
    } else if (status === 'NOT_MENTIONED') {
      this.warnings.push({
        code: 'PAYMENT_NOT_MENTIONED',
        message: 'Payment not mentioned: the full amount is recorded on credit (udhaar)',
      });
    }

    if (total && x.totalAmount && !total.eq(dec(x.totalAmount))) {
      this.warnings.push({
        code: 'TOTAL_MISMATCH',
        params: { calculated: total.toFixed(2), stated: dec(x.totalAmount).toFixed(2) },
        message: `Calculated total ₹${total.toFixed(2)} differs from the stated ₹${x.totalAmount}`,
      });
    }
    return {
      kind: 'TRANSACTION',
      type,
      draft,
      clarifications: this.clarifications,
      warnings: this.warnings,
    };
  }

  payment(type: 'PAYMENT_IN' | 'PAYMENT_OUT', x: AiOperation): Resolution {
    const party = this.party(type, x.party, true);
    const amount = positive(this.answers.paymentAmount ?? x.payment.amount ?? x.totalAmount);
    if (!amount) this.ask({ field: 'paymentAmount', reason: 'MISSING', message: 'How much?' });
    const mode = this.paymentMode(x.payment.mode);
    const draft = {
      type,
      ...(party && { partyId: party.id }),
      ...(amount && { amount }),
      ...(mode && { mode }),
    };
    return {
      kind: 'TRANSACTION',
      type,
      draft,
      clarifications: this.clarifications,
      warnings: this.warnings,
    };
  }

  transfer(x: AiOperation): Resolution {
    const fromFallback = this.fallbackGodown(x.lines);
    const toFallback = x.lines.find((l) => l.toGodown)?.toGodown ?? null;
    const lines = x.lines.map((line, i) => {
      const item = this.item(line, i);
      const from = this.godown(
        line.godown ?? fromFallback,
        'godown',
        this.lineAnswer(i).godownId,
        i,
      );
      const to = this.godown(
        line.toGodown ?? toFallback,
        'toGodown',
        this.lineAnswer(i).toGodownId,
        i,
      );
      if (from && to && from.id === to.id) {
        this.ask({
          field: 'toGodown',
          reason: 'AMBIGUOUS',
          lineIndex: i,
          message: 'Source and destination are the same godown',
          options: this.godowns
            .filter((g) => g.id !== from.id)
            .map((g) => ({ id: g.id, label: `${g.code} · ${g.name}` })),
        });
        return null;
      }
      if (!item) return null;
      const qu = this.quantityAndUnit(item, line, i);
      if (!qu || !from || !to) return null;
      return {
        itemId: item.id,
        fromGodownId: from.id,
        toGodownId: to.id,
        quantity: qu.quantity.toString(),
        unitId: qu.unitId,
        ...(qu.unitSize && { unitSize: qu.unitSize.toString() }),
      };
    });
    if (x.lines.length === 0)
      this.ask({ field: 'item', reason: 'MISSING', message: 'Which product?' });
    return {
      kind: 'TRANSACTION',
      type: 'STOCK_TRANSFER',
      draft: { type: 'STOCK_TRANSFER', lines },
      clarifications: this.clarifications,
      warnings: this.warnings,
    };
  }

  count(x: AiOperation): Resolution {
    const fallback = this.fallbackGodown(x.lines);
    const lines = x.lines.flatMap((line, i) => {
      const item = this.item(line, i);
      const spoken = line.godown ?? fallback;
      // A godown that was said always wins; the screen's godown only fills the gap.
      const answered = this.lineAnswer(i).godownId ?? (spoken ? undefined : this.context.godownId);
      const godown = this.godown(spoken, 'godown', answered, i);
      if (!item) return [];
      const qu = this.quantityAndUnit(item, line, i);
      if (!qu || !godown) return [];
      // Counts are compared in base units; a stated bag size is applied here.
      const quantity = qu.unitSize ? qu.quantity.times(qu.unitSize) : qu.quantity;
      return [
        {
          itemId: item.id,
          godownId: godown.id,
          unitId: qu.unitSize ? item.baseUnitId : qu.unitId,
          quantity: quantity.toString(),
        },
      ];
    });
    if (x.lines.length === 0)
      this.ask({ field: 'item', reason: 'MISSING', message: 'Which product was counted?' });
    return { kind: 'STOCK_COUNT', lines, clarifications: this.clarifications };
  }
}

/** Exposed for tests: the draft type once complete. */
export type CompleteDraft = PostTransactionInput;
