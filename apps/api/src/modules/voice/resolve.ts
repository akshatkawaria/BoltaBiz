import {
  postTransactionInputSchema,
  type AiExtraction,
  type AiLine,
  type ClarificationField,
  type ClarificationReason,
  type PaymentModeInput,
  type PostTransactionInput,
  type voiceAnswersSchema,
} from '@boltabiz/shared';
import type { z } from 'zod';
import { dec, roundMoney, roundQty, type Dec } from '../../domain/decimal.js';
import {
  matchByName,
  matchGodown,
  matchPartyName,
  type MatchResult,
} from '../../domain/matching.js';
import { buildPostingPlan, type PostingCatalog } from '../../domain/posting.js';
import { buildItemUnitFactors } from '../../domain/units.js';
import type { PartyType } from '../../generated/prisma/client.js';

/** Everything the resolver may match against, loaded for ONE business. */
export type CatalogSnapshot = {
  units: { id: string; code: string; name: string; nameHi: string | null; aliases: string[] }[];
  items: {
    id: string;
    name: string;
    nameHi: string | null;
    aliases: string[];
    isActive: boolean;
    baseUnitId: string;
    units: { unitId: string; factor: string }[];
  }[];
  godowns: { id: string; code: string; name: string; nameHi: string | null; isActive: boolean }[];
  parties: { id: string; name: string; type: PartyType; aliases: string[] }[];
};

export type Option = { id: string; label: string };

export type Clarification = {
  field: ClarificationField;
  reason: ClarificationReason;
  lineIndex?: number;
  /** What the user said, if anything. */
  mention?: string | null;
  /** English explanation for API users; the UI shows its own localized text. */
  message: string;
  options: Option[];
};

export type ResolutionWarning = {
  code:
    | 'PAYMENT_NOT_MENTIONED'
    | 'RATE_UNIT_ASSUMED'
    | 'RATE_FROM_TOTAL'
    | 'UNIT_SIZE_APPLIED'
    | 'TOTAL_MISMATCH';
  message: string;
  lineIndex?: number;
  /** Values for a localized message in the UI. */
  params?: Record<string, string>;
};

export type Answers = z.output<typeof voiceAnswersSchema>;

/** Defaults from the screen in use, e.g. the godown being audited. Only fills gaps. */
export type ResolveContext = { godownId?: string | undefined };

export type Resolution =
  | { kind: 'UNSUPPORTED'; message: string }
  | {
      kind: 'TRANSACTION';
      type: 'PURCHASE' | 'SALE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'STOCK_TRANSFER';
      /** Complete only when `clarifications` is empty. */
      draft: Record<string, unknown>;
      clarifications: Clarification[];
      warnings: ResolutionWarning[];
    }
  | {
      kind: 'STOCK_COUNT';
      lines: { itemId: string; godownId: string; unitId: string; quantity: string }[];
      clarifications: Clarification[];
    };

const ROLE: Record<string, PartyType[]> = {
  SALE: ['CUSTOMER', 'BOTH'],
  PURCHASE: ['SUPPLIER', 'BOTH'],
  PAYMENT_IN: ['CUSTOMER', 'BOTH'],
  PAYMENT_OUT: ['SUPPLIER', 'BOTH'],
};

const MODE_OPTIONS: Option[] = [
  { id: 'CASH', label: 'Cash' },
  { id: 'UPI', label: 'UPI' },
  { id: 'BANK', label: 'Bank' },
];

/** Resolves AI mentions to this business's records, asking instead of guessing. */
export function resolveExtraction(
  extraction: AiExtraction,
  snapshot: CatalogSnapshot,
  answers: Answers = {},
  context: ResolveContext = {},
): Resolution {
  const r = new Resolver(snapshot, answers, context);
  switch (extraction.intent) {
    case 'SALE':
    case 'PURCHASE':
      return r.trade(extraction.intent, extraction);
    case 'PAYMENT_IN':
    case 'PAYMENT_OUT':
      return r.payment(extraction.intent, extraction);
    case 'STOCK_TRANSFER':
      return r.transfer(extraction);
    case 'STOCK_COUNT':
      return r.count(extraction);
    default:
      return {
        kind: 'UNSUPPORTED',
        message:
          'This does not look like a purchase, sale, payment, transfer or stock count. Please rephrase.',
      };
  }
}

class Resolver {
  readonly clarifications: Clarification[] = [];
  readonly warnings: ResolutionWarning[] = [];
  private readonly items;
  private readonly units;
  private readonly godowns;

  constructor(
    private readonly s: CatalogSnapshot,
    private readonly answers: Answers,
    private readonly context: ResolveContext = {},
  ) {
    this.items = s.items.filter((i) => i.isActive);
    this.units = s.units;
    this.godowns = s.godowns.filter((g) => g.isActive);
  }

  private ask(c: Omit<Clarification, 'options'> & { options?: Option[] }) {
    this.clarifications.push({ ...c, options: c.options ?? [] });
  }

  private lineAnswer(i: number) {
    return this.answers.lines?.[i] ?? {};
  }

  // ───────────── entity resolution ─────────────

  private pick<T extends { id: string }>(
    field: ClarificationField,
    mention: string | null,
    match: (m: string) => MatchResult,
    all: T[],
    label: (t: T) => string,
    lineIndex?: number,
  ): T | null {
    if (!mention) {
      this.ask({
        field,
        reason: 'MISSING',
        lineIndex,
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
    const options = shown.map((t) => ({
      id: t.id,
      label: label(t),
    }));
    this.ask({
      field,
      reason: m.kind === 'ambiguous' ? 'AMBIGUOUS' : 'NOT_FOUND',
      lineIndex,
      mention,
      message:
        m.kind === 'ambiguous'
          ? `"${mention}" matches more than one ${field}`
          : `No ${field} called "${mention}"`,
      options,
    });
    return null;
  }

  private byId<T extends { id: string }>(list: T[], id: string | undefined): T | null {
    return id ? (list.find((t) => t.id === id) ?? null) : null;
  }

  party(type: string, mention: string | null, required: boolean) {
    const answered = this.byId(this.s.parties, this.answers.partyId);
    if (answered) return answered;
    if (!mention && !required) return null;
    const roles = ROLE[type] ?? [];
    const preferred = this.s.parties.filter((p) => roles.includes(p.type));
    const candidates = (list: typeof preferred) =>
      list.map((p) => ({ id: p.id, names: [p.name, ...p.aliases] }));
    // Payments may come from any party; prefer the usual role, then fall back to everyone.
    const pool =
      (type === 'PAYMENT_IN' || type === 'PAYMENT_OUT') &&
      mention &&
      matchPartyName(mention, candidates(preferred)).kind === 'none'
        ? this.s.parties
        : preferred;
    return this.pick(
      'party',
      mention,
      (m) => matchPartyName(m, candidates(pool)),
      pool,
      (p) => p.name,
    );
  }

  item(line: AiLine, i: number) {
    return (
      this.byId(this.items, this.lineAnswer(i).itemId) ??
      this.pick(
        'item',
        line.item,
        (m) =>
          matchByName(
            m,
            this.items.map((it) => ({ id: it.id, names: [it.name, it.nameHi, ...it.aliases] })),
          ),
        this.items,
        (it) => it.name,
        i,
      )
    );
  }

  godown(
    mention: string | null,
    field: 'godown' | 'toGodown',
    answered: string | undefined,
    i: number,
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

  private itemUnitOptions(item: CatalogSnapshot['items'][number]): Option[] {
    return item.units.map((iu) => {
      const unit = this.units.find((u) => u.id === iu.unitId);
      return { id: iu.unitId, label: unit ? unit.code : iu.unitId };
    });
  }

  private factor(item: CatalogSnapshot['items'][number], unitId: string): Dec | null {
    const f = item.units.find((u) => u.unitId === unitId)?.factor;
    return f ? dec(f) : null;
  }

  /**
   * Resolves the line's unit for this item. When the speaker states the bag size
   * ("har bori 50 kilo") and it differs from the configured size, the quantity is converted to
   * the base unit so stock is exact, and a warning explains it.
   */
  quantityAndUnit(item: CatalogSnapshot['items'][number], line: AiLine, i: number) {
    const ans = this.lineAnswer(i);
    const quantityText = ans.quantity ?? line.quantity;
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
    const spokenUnitId = unitId;
    const quantity = dec(quantityText);

    // Stated bag size takes precedence over the configured one.
    if (!ans.unitId && line.unitSize?.quantity && line.unitSize.unit) {
      const sizeUnit = this.unitByMention(line.unitSize.unit);
      const sizeFactor = sizeUnit ? this.factor(item, sizeUnit.id) : null;
      if (sizeFactor) {
        const statedFactor = dec(line.unitSize.quantity).times(sizeFactor);
        const configured = this.factor(item, unitId);
        if (!configured || !configured.eq(statedFactor)) {
          const base = quantity.times(statedFactor);
          if (!roundQty(base).eq(base)) {
            this.ask({
              field: 'quantity',
              reason: 'NOT_EXACT',
              lineIndex: i,
              message: 'Quantity cannot be converted exactly',
            });
            return null;
          }
          const unitCode = this.units.find((u) => u.id === spokenUnitId)?.code ?? '';
          this.warnings.push({
            code: 'UNIT_SIZE_APPLIED',
            lineIndex: i,
            params: {
              quantity: quantityText,
              unit: unitCode,
              size: statedFactor.toString(),
              base: base.toString(),
              usual: configured?.toString() ?? '',
            },
            message: `${quantityText} ${unitCode} × ${statedFactor.toString()} = ${base.toString()} (base unit)${
              configured
                ? `; the usual ${unitCode} for ${item.name} is ${configured.toString()}`
                : ''
            }`,
          });
          return { quantity: base, unitId: item.baseUnitId, spokenUnitId, statedFactor };
        }
      }
    }

    if (!this.factor(item, unitId)) {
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
    return { quantity, unitId, spokenUnitId, statedFactor: null as Dec | null };
  }

  /** Rate as spoken, or derived exactly from a stated amount; never invented. */
  rate(
    item: CatalogSnapshot['items'][number],
    line: AiLine,
    i: number,
    qu: { quantity: Dec; unitId: string; spokenUnitId: string; statedFactor: Dec | null },
    statedAmount: string | null,
  ): { rate: string; rateUnitId: string } | null {
    const ans = this.lineAnswer(i);
    const rateText = ans.rate ?? line.rate;
    if (rateText) {
      let rateUnitId = ans.rateUnitId ?? null;
      if (!rateUnitId && line.rateUnit) {
        const u = this.unitByMention(line.rateUnit);
        if (!u || !this.factor(item, u.id)) {
          this.ask({
            field: 'rate',
            reason: 'NOT_CONFIGURED',
            lineIndex: i,
            mention: line.rateUnit,
            message: `Price unit "${line.rateUnit}" is not set up for ${item.name}`,
            options: this.itemUnitOptions(item),
          });
          return null;
        }
        rateUnitId = u.id;
      }
      if (!rateUnitId) {
        // Price unit not said: it is per the unit spoken with the quantity.
        if (qu.statedFactor) {
          // Bag size differs from the configured one: price per actual bag → per base unit.
          const perBase = dec(rateText).div(qu.statedFactor);
          if (!roundMoney(perBase).eq(perBase)) {
            this.ask({
              field: 'rate',
              reason: 'NOT_EXACT',
              lineIndex: i,
              message: 'Say the price per kg or per quintal',
            });
            return null;
          }
          return { rate: perBase.toString(), rateUnitId: item.baseUnitId };
        }
        rateUnitId = qu.spokenUnitId;
        this.warnings.push({
          code: 'RATE_UNIT_ASSUMED',
          lineIndex: i,
          params: { unit: this.units.find((u) => u.id === rateUnitId)?.code ?? '' },
          message: `Price taken as per ${this.units.find((u) => u.id === rateUnitId)?.code ?? 'unit'}`,
        });
      }
      return { rate: rateText, rateUnitId };
    }

    if (statedAmount) {
      const amount = dec(statedAmount);
      const perUnit = amount.div(qu.quantity);
      if (roundMoney(perUnit).eq(perUnit)) {
        const unitCode = this.units.find((u) => u.id === qu.unitId)?.code ?? '';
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
    this.ask({ field: 'rate', reason: 'MISSING', lineIndex: i, message: 'What is the rate?' });
    return null;
  }

  private fallbackGodown(lines: AiLine[]) {
    return lines.find((l) => l.godown)?.godown ?? null;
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

  trade(type: 'SALE' | 'PURCHASE', x: AiExtraction): Resolution {
    if (x.lines.length === 0) {
      this.ask({
        field: 'item',
        reason: 'MISSING',
        message: 'Which product?',
        options: this.items.map((i) => ({ id: i.id, label: i.name })),
      });
    }
    const fallback = this.fallbackGodown(x.lines);
    const lines = x.lines.map((line, i) => {
      const item = this.item(line, i);
      const godown = this.godown(line.godown ?? fallback, 'godown', this.lineAnswer(i).godownId, i);
      if (!item) return null;
      const qu = this.quantityAndUnit(item, line, i);
      if (!qu) return null;
      const statedAmount = line.amount ?? (x.lines.length === 1 ? x.totalAmount : null);
      const rate = this.rate(item, line, i, qu, statedAmount);
      if (!rate || !godown) return null;
      return {
        itemId: item.id,
        godownId: godown.id,
        quantity: qu.quantity.toString(),
        unitId: qu.unitId,
        ...rate,
      };
    });

    const status = x.payment.status;
    const fullyPaid = status === 'FULL';
    const party = this.party(type, x.party, !(type === 'SALE' && fullyPaid));
    const draft: Record<string, unknown> = { type, lines, ...(party && { partyId: party.id }) };

    const total = this.clarifications.length === 0 ? this.planTotal(draft) : null;
    if (this.answers.paymentAmount || status === 'PARTIAL') {
      const amount = this.answers.paymentAmount ?? x.payment.amount;
      if (!amount)
        this.ask({ field: 'paymentAmount', reason: 'MISSING', message: 'How much was paid?' });
      const mode = this.paymentMode(x.payment.mode);
      if (amount && mode) draft.payment = { amount, mode };
    } else if (fullyPaid) {
      const mode = this.paymentMode(x.payment.mode);
      if (total && mode) draft.payment = { amount: total.toFixed(2), mode };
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

  payment(type: 'PAYMENT_IN' | 'PAYMENT_OUT', x: AiExtraction): Resolution {
    const party = this.party(type, x.party, true);
    const amount = this.answers.paymentAmount ?? x.payment.amount ?? x.totalAmount;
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

  transfer(x: AiExtraction): Resolution {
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

  count(x: AiExtraction): Resolution {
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
      return [
        {
          itemId: item.id,
          godownId: godown.id,
          unitId: qu.unitId,
          quantity: qu.quantity.toString(),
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
