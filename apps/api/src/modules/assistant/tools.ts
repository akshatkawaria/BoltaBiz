import {
  assistantToolArgs,
  idempotencyKeyForPreview,
  SERVER_TOOLS,
  transactionListQuerySchema,
  type ServerTool,
} from '@boltabiz/shared';
import { Type, type FunctionDeclaration } from '@google/genai';
import { dec, ZERO } from '../../domain/decimal.js';
import { matchByName, matchItemName, matchPartyName } from '../../domain/matching.js';
import { buildItemUnitFactors, wholePackages } from '../../domain/units.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { addItemUnit } from '../catalog/catalog.service.js';
import { money, qty } from '../catalog/catalog.dto.js';
import { periodRange, profitForPeriod } from '../plans/profit.service.js';
import { answerBalance, answerStock } from '../plans/questions.service.js';
import { listTransactions } from '../transactions/transactions.queries.js';
import type { CatalogSnapshot } from '../voice/resolve.js';
import { interpretVoiceCommand, loadSnapshot } from '../voice/voice.service.js';

/**
 * Tools the Live model may call. They are requests only: each one is validated with the shared
 * zod schemas and runs as the signed-in user through the app's existing services. Nothing here
 * posts a transaction — confirming is done by the browser with the signed preview, on the
 * user's explicit yes, through the normal confirm endpoints.
 */
export const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'prepare_transactions',
    description:
      'Check and price the purchases, sales, payments and transfers the user described, without saving anything. Send the COMPLETE current plan every time (after each answer or correction). Returns questions to ask the user (ask only the first), or a READY preview to summarise and confirm.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        plan_json: {
          type: Type.STRING,
          description: 'The whole plan as a JSON string in the PLAN FORMAT from your instructions.',
        },
      },
      required: ['plan_json'],
    },
  },
  {
    name: 'get_stock',
    description:
      'Current stock from the books, per godown, in bags and kg. Leave item or godown empty for all.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        item: { type: Type.STRING, description: 'Product as spoken, e.g. "chana"' },
        godown: { type: Type.STRING, description: 'Godown as spoken, e.g. "Godown 1"' },
      },
    },
  },
  {
    name: 'get_party_balance',
    description:
      'How much a party owes us (udhaar / receivable) or we owe them (payable). Leave party empty for everyone.',
    parameters: {
      type: Type.OBJECT,
      properties: { party: { type: Type.STRING, description: 'Party name as spoken' } },
    },
  },
  {
    name: 'get_business_summary',
    description:
      'Sales, purchases or gross profit for today, an earlier day (daysAgo: 1 = kal), the last 7 days (period WEEK) or this month (MONTH); optionally for one product.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        kind: { type: Type.STRING, enum: ['SALES', 'PURCHASES', 'PROFIT'] },
        daysAgo: { type: Type.INTEGER, description: '0 = today, 1 = yesterday' },
        period: { type: Type.STRING, enum: ['DAY', 'WEEK', 'MONTH'] },
        item: { type: Type.STRING, description: 'Product as spoken, optional' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'get_recent_transactions',
    description: 'The latest posted entries, optionally of one type or one party.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: ['SALE', 'PURCHASE', 'PAYMENT_IN', 'PAYMENT_OUT', 'STOCK_TRANSFER'],
        },
        party: { type: Type.STRING },
        limit: { type: Type.INTEGER, description: '1 to 10' },
      },
    },
  },
  {
    name: 'save_package_size',
    description:
      'Owner only, and only after the owner says yes: keep a package weight as the product default, e.g. 1 bori Chawal = 50 kg.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        item: { type: Type.STRING },
        unit: { type: Type.STRING, description: 'Package, e.g. bori or katta' },
        kg: { type: Type.STRING, description: 'Weight of one package in kg, e.g. "50"' },
      },
      required: ['item', 'unit', 'kg'],
    },
  },
  {
    name: 'confirm_transactions',
    description:
      'Record the READY preview. Call ONLY right after the user explicitly says yes in their latest words. Returns posted: true only when saved.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        previewId: { type: Type.STRING, description: 'previewId from the READY result' },
      },
      required: ['previewId'],
    },
  },
  {
    name: 'cancel_transactions',
    description: 'Drop the pending, unsaved entries when the user says cancel / rehne do.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
];

/** The text chat's tools: read the books and prepare entries — nothing that posts or edits. */
export const CHAT_TOOL_DECLARATIONS = TOOL_DECLARATIONS.filter((d) =>
  [
    'prepare_transactions',
    'get_stock',
    'get_party_balance',
    'get_business_summary',
    'get_recent_transactions',
  ].includes(d.name ?? ''),
);

export type ToolDeps = { secret: string };
export type ToolResult = {
  /** What the model sees: compact facts, never tokens. */
  forModel: Record<string, unknown>;
  /** For the browser only (prepare_transactions READY): the signed preview it may confirm. */
  preview?: {
    previewId: string;
    kind: 'plan' | 'transaction';
    canPost: boolean;
    confirm: unknown;
    view: unknown;
    newSizes: unknown;
  } | null;
};

export function isServerTool(name: string): name is ServerTool {
  return (SERVER_TOOLS as readonly string[]).includes(name);
}

export async function runTool(
  db: Db,
  actor: ActorContext,
  deps: ToolDeps,
  name: ServerTool,
  raw: unknown,
): Promise<ToolResult> {
  switch (name) {
    case 'prepare_transactions':
      return prepare(db, actor, deps, parseInput(assistantToolArgs.prepare_transactions, raw));
    case 'get_stock': {
      const a = parseInput(assistantToolArgs.get_stock, raw);
      return { forModel: await stock(db, actor.businessId, a.item, a.godown) };
    }
    case 'get_party_balance': {
      const a = parseInput(assistantToolArgs.get_party_balance, raw);
      const snapshot = await loadSnapshot(db, actor.businessId);
      const answer = await answerBalance(db, actor.businessId, snapshot, a.party);
      return { forModel: { ...answer, rows: answer.rows.slice(0, 20) } };
    }
    case 'get_business_summary':
      return {
        forModel: await summary(
          db,
          actor.businessId,
          parseInput(assistantToolArgs.get_business_summary, raw),
        ),
      };
    case 'get_recent_transactions':
      return {
        forModel: await recent(
          db,
          actor.businessId,
          parseInput(assistantToolArgs.get_recent_transactions, raw),
        ),
      };
    case 'save_package_size':
      return {
        forModel: await saveSize(db, actor, parseInput(assistantToolArgs.save_package_size, raw)),
      };
  }
}

// ───────────── transactions: the existing voice → plan → preview pipeline ─────────────

async function prepare(
  db: Db,
  actor: ActorContext,
  deps: ToolDeps,
  args: { plan_json: string; heard?: string | undefined },
): Promise<ToolResult> {
  let plan: unknown;
  try {
    plan = JSON.parse(args.plan_json);
  } catch {
    throw new AppError('VALIDATION_ERROR', 'plan_json is not valid JSON');
  }
  // What the user actually said cross-checks names and numbers the model reports (the same
  // guards as typed commands). Without a transcript, the plan's own words are used.
  const heard = (args.heard ?? '').trim().slice(-2000);
  const text = heard.length >= 2 ? heard : wordsOf(plan).slice(0, 2000) || 'voice command';
  const result = await interpretVoiceCommand(
    db,
    actor,
    { extractor: null, secret: deps.secret },
    { text, extraction: plan },
  );

  if (result.status === 'NEEDS_CLARIFICATION') {
    return {
      forModel: {
        status: 'NEEDS_CLARIFICATION',
        questions: result.clarifications.map(describeQuestion),
        instruction:
          'Ask the user ONLY questions[0], briefly, in their language. Then fix the plan and call prepare_transactions again.',
      },
      preview: null,
    };
  }
  if (result.status === 'READY') {
    const ready = result as { plan?: unknown; preview?: unknown };
    const kind = ready.plan ? 'plan' : 'transaction';
    const view = (ready.plan ?? ready.preview) as PreviewView;
    const confirm = view.confirm as { previewToken: string } | null;
    const previewId = confirm ? idempotencyKeyForPreview(confirm.previewToken) : null;
    return {
      forModel: {
        status: 'READY',
        previewId,
        canPost: view.canPost,
        ...describePreview(kind, view),
        warnings: result.warnings.map((w) => w.message),
        instruction: view.canPost
          ? 'Give a very short spoken summary and ask whether to record it. Call confirm_transactions only after an explicit yes.'
          : 'This cannot be recorded as it is: tell the user the problem briefly and ask what to change.',
      },
      preview: previewId
        ? { previewId, kind, canPost: view.canPost, confirm, view, newSizes: result.newSizes ?? [] }
        : null,
    };
  }
  if (result.status === 'ANSWER') return { forModel: { status: 'ANSWER', answer: result.answer } };
  if (result.status === 'STOCK_COUNT')
    return {
      forModel: {
        status: 'STOCK_COUNT',
        counts: result.stockCount,
        instruction:
          'Tell the user how the count compares; counts are recorded from the Stock audit page.',
      },
    };
  return { forModel: { status: 'UNSUPPORTED', message: result.message } };
}

/** The values of a plan as words, for the cross-checks when no transcript was sent. */
function wordsOf(plan: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(plan);
  return out.join(' ');
}

type Question = {
  field: string;
  reason: string;
  operationIndex?: number;
  lineIndex?: number;
  mention?: string | null;
  options: { id: string; label: string }[];
  params?: Record<string, string>;
  appliesTo?: { operationIndex: number; lineIndex: number; party?: string | null }[];
};

function describeQuestion(c: Question) {
  const step = (c.operationIndex ?? 0) + 1;
  const line = c.lineIndex !== undefined ? c.lineIndex + 1 : undefined;
  const steps = c.appliesTo?.map((a) => a.operationIndex + 1) ?? [step];
  const at = `step ${steps.join(', ')}${line && !c.appliesTo ? ` line ${line}` : ''}`;
  const options = c.options
    .filter((o) => o.id !== '__new_party__')
    .map((o) => o.label)
    .slice(0, 8);
  const newParty = c.options.find((o) => o.id === '__new_party__');
  const p = c.params ?? {};
  const fix = (() => {
    switch (c.field) {
      case 'unitSize':
        return c.reason === 'AMBIGUOUS'
          ? `Ask which ${p.unit} of ${p.item}: ${p.sizes} ${p.base}. Then set "unitSize":{"quantity":"<kg>","unit":"kg"} on every ${p.item} line in ${p.unit} (${at}).`
          : `Ask how many kg one ${p.unit} of ${p.item} weighs. Then set "unitSize":{"quantity":"<kg>","unit":"kg"} on every ${p.item} line in ${p.unit} (${at}).`;
      case 'godown':
        return c.appliesTo
          ? `Ask ONE question: are the sales to ${p.parties?.split('|').join(' and ')} from the same godown or different godowns, and which. Then set "godown" on each of those sale lines (${at}).`
          : `Ask which godown, then set "godown" (${at}).`;
      case 'party':
        return `Set "party" of step ${step} to one of the options exactly${newParty ? `, or keep "${newParty.label}" if it is a new party` : ''}.`;
      case 'item':
        return `Set "item" (${at}) to one of the options exactly, on every line with that product.`;
      case 'rate':
        return c.options.length
          ? `Ask whether the price is per ${options.join(' or ')}; set "rateUnit" (${at}).`
          : `Ask the price per ${p.unit ?? 'unit'}; set "rate" and "rateUnit" (${at}).`;
      case 'paymentAmount':
        return `Ask how much was paid; set payment.amount${c.reason === 'NOT_EXACT' ? '' : ' and payment.status "PARTIAL"'} (step ${step}).`;
      case 'paymentMode':
        return `Ask cash, UPI or bank; set payment.mode (step ${step}).`;
      case 'date':
        return `Ask how many days ago it happened (0 = today, at most ${p.max ?? 30}); set "daysAgo" (step ${step}).`;
      case 'allocation':
        return `The godown split does not add up; ask and fix "quantity"/"allocations" (${at}).`;
      default:
        return `Ask for the ${c.field}; set it in the plan (${at}).`;
    }
  })();
  return {
    about: c.field,
    reason: c.reason,
    at,
    said: c.mention ?? null,
    options,
    details: p,
    fix,
  };
}

type PreviewLine = {
  item: { name: string } | null;
  godown: { code: string } | null;
  toGodown?: { code: string } | null;
  unit: { code: string } | null;
  quantity: string;
  quantityBase: string;
  baseUnit?: string | null;
  packages?: { whole: string; rest: string; restUnit?: string } | null;
  rate: string | null;
  rateUnit: { code: string } | null;
  amount: string;
};
type PreviewOp = {
  type: string;
  party: { name: string; isNew?: boolean; balanceAfter?: string; directionAfter?: string } | null;
  lines: PreviewLine[];
  totalAmount: string;
  paidAmount: string;
  creditAmount: string;
  paymentMode: string | null;
  warnings?: { code: string; message: string }[];
};
export type PreviewView = {
  canPost: boolean;
  confirm: unknown;
  operations?: PreviewOp[];
  transaction?: PreviewOp;
  summary?: Record<string, unknown>;
  stockEffects?: {
    godown: { code: string } | null;
    item: { name: string } | null;
    after: string;
    baseUnit?: string | null;
  }[];
  warnings?: { code: string; message: string }[];
};

/** "17 bori + 10 kg": bags whole, as everywhere else in the app. */
export function bagsText(l: {
  quantity: string;
  unit: { code: string } | null;
  packages?: PreviewLine['packages'];
}) {
  const unit = l.unit?.code ?? '';
  const p = l.packages;
  if (!p) return `${Number(l.quantity)} ${unit}`.trim();
  const parts = [
    p.whole !== '0' ? `${p.whole} ${unit}` : null,
    p.rest !== '0' ? `${p.rest} ${p.restUnit ?? 'kg'}` : null,
  ].filter(Boolean);
  return parts.join(' + ') || `0 ${unit}`;
}

export function describePreview(kind: 'plan' | 'transaction', view: PreviewView) {
  const ops =
    kind === 'plan' ? (view.operations ?? []) : view.transaction ? [view.transaction] : [];
  const steps = ops.map((o, i) => ({
    step: i + 1,
    type: o.type,
    party: o.party ? `${o.party.name}${o.party.isNew ? ' (new party)' : ''}` : null,
    lines: o.lines.map((l) => ({
      item: l.item?.name ?? null,
      quantity: bagsText(l),
      kg: `${Number(l.quantityBase)} ${l.baseUnit ?? 'kg'}`,
      rate: l.rate ? `₹${l.rate}/${l.rateUnit?.code ?? l.unit?.code ?? ''}` : null,
      amount: l.amount !== '0.00' ? `₹${l.amount}` : null,
      godown: l.toGodown ? `${l.godown?.code} → ${l.toGodown.code}` : (l.godown?.code ?? null),
    })),
    total: `₹${o.totalAmount}`,
    paid:
      o.paidAmount !== '0.00'
        ? `₹${o.paidAmount}${o.paymentMode ? ` ${o.paymentMode}` : ''}`
        : null,
    udhaar: o.creditAmount !== '0.00' ? `₹${o.creditAmount}` : null,
    partyBalanceAfter: o.party?.balanceAfter
      ? `₹${o.party.balanceAfter} (${o.party.directionAfter})`
      : null,
  }));
  const problems = [
    ...ops.flatMap((o) => (o.warnings ?? []).filter((w) => w.code === 'INSUFFICIENT_STOCK')),
    ...(view.warnings ?? []).filter((w) => w.code === 'INSUFFICIENT_STOCK'),
  ].map((w) => w.message);
  return {
    steps,
    totals: view.summary ?? null,
    stockAfter: (view.stockEffects ?? []).map(
      (s) => `${s.godown?.code} ${s.item?.name}: ${Number(s.after)} ${s.baseUnit ?? 'kg'}`,
    ),
    problems,
  };
}

// ───────────── read-only questions ─────────────

async function stock(db: Db, businessId: string, item: string | null, godown: string | null) {
  const snapshot = await loadSnapshot(db, businessId);
  const answer = await answerStock(db, businessId, snapshot, item, godown);
  const rows = answer.rows.map((r) => ({
    godown: `${r.godown.code} (${r.godown.name})`,
    item: r.item.name,
    stock:
      r.unit && r.inUnit !== null
        ? bagsText({ quantity: r.inUnit, unit: { code: r.unit }, packages: r.packages })
        : `${Number(r.quantityBase)} ${r.baseUnit}`,
    kg: Number(r.quantityBase),
  }));
  return {
    notFound: answer.notFound,
    rows: rows.slice(0, 40),
    /** Combined across godowns, per product. */
    totals: totalsByItem(snapshot, answer.rows),
  };
}

function totalsByItem(
  snapshot: CatalogSnapshot,
  rows: { item: { id: string; name: string }; quantityBase: string; unit: string | null }[],
) {
  const byItem = new Map<
    string,
    { name: string; base: ReturnType<typeof dec>; unit: string | null }
  >();
  for (const r of rows) {
    const t = byItem.get(r.item.id) ?? { name: r.item.name, base: ZERO, unit: r.unit };
    t.base = t.base.plus(dec(r.quantityBase));
    byItem.set(r.item.id, t);
  }
  return [...byItem.entries()].map(([itemId, t]) => {
    const item = snapshot.items.find((i) => i.id === itemId);
    const unit = snapshot.units.find((u) => u.code === t.unit);
    const size = item && unit ? buildItemUnitFactors(item).factors.get(unit.id) : undefined;
    const base = snapshot.units.find((u) => u.id === item?.baseUnitId)?.code ?? 'kg';
    return {
      item: t.name,
      kg: Number(qty(t.base)),
      stock:
        size && unit && unit.kind === 'COUNT'
          ? bagsText({
              quantity: '0',
              unit: { code: unit.code },
              packages: wholePackages(t.base, size, base),
            })
          : `${Number(qty(t.base))} ${base}`,
    };
  });
}

async function summary(
  db: Db,
  businessId: string,
  a: {
    kind: 'SALES' | 'PURCHASES' | 'PROFIT';
    daysAgo?: number | null | undefined;
    period?: 'DAY' | 'WEEK' | 'MONTH' | null | undefined;
    item: string | null;
  },
) {
  const when = { daysAgo: a.daysAgo ?? 0, period: a.period ?? 'DAY' };
  if (a.kind === 'PROFIT') {
    const p = await profitForPeriod(db, businessId, when);
    return {
      period: p.period,
      sales: p.revenue,
      costOfGoodsSold: p.costOfGoodsSold,
      grossProfit: p.grossProfit,
      profitIsComplete: p.complete,
      purchases: p.purchases,
      cashReceived: p.cashReceived,
      udhaarGiven: p.udhaarGiven,
      note: 'Gross profit (sales minus cost of goods); expenses such as transport, labour and rent are not included.',
    };
  }
  const range = periodRange(when);
  const snapshot = await loadSnapshot(db, businessId);
  let itemId: string | undefined;
  if (a.item) {
    const m = matchItemName(a.item, snapshot.items);
    if (m.kind !== 'unique')
      return {
        period: range.label,
        itemNotClear: a.item,
        options:
          m.kind === 'ambiguous'
            ? snapshot.items.filter((i) => m.ids.includes(i.id)).map((i) => i.name)
            : [],
      };
    itemId = m.id;
  }
  const type: 'SALE' | 'PURCHASE' = a.kind === 'SALES' ? 'SALE' : 'PURCHASE';
  const scope = {
    businessId,
    type,
    status: 'POSTED' as const,
    occurredAt: { gte: range.from, lt: range.to },
  };
  const [lines, totals] = await Promise.all([
    db.transactionLine.groupBy({
      by: ['itemId'],
      where: { businessId, ...(itemId && { itemId }), transaction: scope },
      _sum: { quantityBase: true, amount: true },
    }),
    db.transaction.aggregate({
      where: { ...scope, ...(itemId && { lines: { some: { itemId } } }) },
      _count: true,
      _sum: { totalAmount: true, paidAmount: true },
    }),
  ]);
  return {
    period: range.label,
    kind: a.kind,
    entries: totals._count,
    total: money(dec(totals._sum?.totalAmount ?? 0)),
    paid: money(dec(totals._sum?.paidAmount ?? 0)),
    udhaar: money(dec(totals._sum?.totalAmount ?? 0).minus(dec(totals._sum?.paidAmount ?? 0))),
    byProduct: lines.map((l) => {
      const item = snapshot.items.find((i) => i.id === l.itemId);
      const base = dec(l._sum?.quantityBase ?? 0);
      const bag = item?.units.find(
        (u) =>
          u.unitId !== item.baseUnitId &&
          snapshot.units.find((x) => x.id === u.unitId)?.kind === 'COUNT',
      );
      const size = bag && item ? buildItemUnitFactors(item).factors.get(bag.unitId) : undefined;
      const baseCode = snapshot.units.find((u) => u.id === item?.baseUnitId)?.code ?? 'kg';
      return {
        item: item?.name ?? l.itemId,
        quantity:
          size && bag
            ? bagsText({
                quantity: '0',
                unit: { code: snapshot.units.find((u) => u.id === bag.unitId)!.code },
                packages: wholePackages(base, size, baseCode),
              })
            : `${Number(qty(base))} ${baseCode}`,
        amount: money(dec(l._sum?.amount ?? 0)),
      };
    }),
  };
}

async function recent(
  db: Db,
  businessId: string,
  a: {
    type?: 'SALE' | 'PURCHASE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'STOCK_TRANSFER' | null | undefined;
    party: string | null;
    limit?: number | null | undefined;
  },
) {
  let partyId: string | undefined;
  if (a.party) {
    const snapshot = await loadSnapshot(db, businessId);
    const m = matchPartyName(
      a.party,
      snapshot.parties.map((p) => ({ id: p.id, names: [p.name, ...p.aliases] })),
    );
    if (m.kind !== 'unique')
      return {
        partyNotClear: a.party,
        options:
          m.kind === 'ambiguous'
            ? snapshot.parties.filter((p) => m.ids.includes(p.id)).map((p) => p.name)
            : [],
      };
    partyId = m.id;
  }
  const query = transactionListQuerySchema.parse({
    limit: a.limit ?? 5,
    ...(a.type && { type: a.type }),
    ...(partyId && { partyId }),
  });
  const { data } = await listTransactions(db, businessId, query);
  return {
    entries: data.map((t) => ({
      voucher: t.voucherNo,
      type: t.type,
      status: t.status,
      date: t.occurredAt,
      party: t.party?.name ?? null,
      total: t.totalAmount,
      paid: t.paidAmount,
      udhaar: t.creditAmount,
      items: (t.items ?? []).map(
        (i) =>
          `${i.item.name} ${bagsText({ quantity: i.quantity, unit: { code: i.unit }, packages: i.packages })}`,
      ),
    })),
  };
}

async function saveSize(
  db: Db,
  actor: ActorContext,
  a: { item: string; unit: string; kg: string },
) {
  if (actor.role !== 'OWNER')
    throw new AppError('FORBIDDEN', 'Only the owner can change product package sizes');
  const snapshot = await loadSnapshot(db, actor.businessId);
  const item = matchItemName(a.item, snapshot.items);
  const unit = matchByName(
    a.unit,
    snapshot.units.map((u) => ({ id: u.id, names: [u.code, u.name, u.nameHi, ...u.aliases] })),
  );
  if (item.kind !== 'unique' || unit.kind !== 'unique')
    throw new AppError('VALIDATION_ERROR', 'Which product and package? Say the exact names.');
  const saved = await addItemUnit(db, actor.businessId, item.id, { unitId: unit.id, factor: a.kg });
  return {
    saved: true,
    item: saved.name,
    sizes: saved.units
      .filter((u) => u.isActive && u.unitId === unit.id)
      .map((u) => `1 ${u.unit.code} = ${Number(u.factor)} kg${u.isDefault ? ' (default)' : ''}`),
  };
}
