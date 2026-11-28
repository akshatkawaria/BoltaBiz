import { createHash } from 'node:crypto';
import {
  confirmPlanSchema,
  NEW_PARTY_REF_PREFIX,
  planInputSchema,
  type ParsedPlanInput,
  type ParsedTransactionInput,
} from '@boltabiz/shared';
import { dec, sum, ZERO, type Dec } from '../../domain/decimal.js';
import {
  buildPostingPlan,
  projectStock,
  stockKey,
  type PostingCatalog,
  type PostingPlan,
} from '../../domain/posting.js';
import { grossProfit, purchaseCost, type PurchaseCost } from '../../domain/profit.js';
import { normalizeAliases } from '../../domain/text.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { isUniqueViolation } from '../../lib/prismaErrors.js';
import { signToken, verifyToken } from '../../lib/tokens.js';
import { parseInput } from '../../lib/validation.js';
import { isPackageUnit, wholePackages } from '../../domain/units.js';
import { balanceDirection, money, qty } from '../catalog/catalog.dto.js';
import { loadCatalog, writePosting, type Tx } from '../posting/posting.service.js';
import { PREVIEW_TTL_SECONDS } from '../transactions/transactions.workflow.js';
import { latestPurchaseCosts, profitOfSales } from './profit.service.js';

/**
 * A plan is several transactions from one dictated command (buy, split between godowns, sell,
 * sell again…). Same rules as a single transaction, applied in spoken order:
 *
 *   preview — validates every operation with the posting engine, projects stock and party
 *             balances step by step, computes the summary. Writes nothing. Signed token.
 *   confirm — the identical plan + token + one Idempotency-Key. New parties are created and
 *             every operation is posted in ONE database transaction: all or nothing.
 */

type PreviewClaims = { bid: string; sub: string; h: string };

const MAX_KEY_LENGTH = 96;

export function planFingerprint(plan: ParsedPlanInput): string {
  return createHash('sha256')
    .update(`plan:${JSON.stringify(plan)}`)
    .digest('base64url');
}

function authorize(actor: ActorContext, plan: ParsedPlanInput) {
  for (const op of plan.operations) {
    if ('negativeStockOverride' in op && op.negativeStockOverride && actor.role !== 'OWNER')
      throw new AppError('FORBIDDEN', 'Only the owner can allow stock to go below zero');
  }
}

const newRef = (partyId: string | undefined) =>
  partyId?.startsWith(NEW_PARTY_REF_PREFIX) ? partyId.slice(NEW_PARTY_REF_PREFIX.length) : null;

/** Loads everything the operations reference, scoped to the business, plus the new parties. */
async function planCatalog(
  db: Db | Tx,
  businessId: string,
  plan: ParsedPlanInput,
  partyIds: ReadonlyMap<string, string> = new Map(),
): Promise<PostingCatalog> {
  const merged: PostingCatalog = { items: new Map(), godownIds: new Set(), parties: new Map() };
  for (const op of plan.operations) {
    const c = await loadCatalog(db, businessId, op);
    for (const [k, v] of c.items) (merged.items as Map<string, typeof v>).set(k, v);
    for (const g of c.godownIds) (merged.godownIds as Set<string>).add(g);
    for (const [k, v] of c.parties) (merged.parties as Map<string, typeof v>).set(k, v);
  }
  for (const p of plan.newParties) {
    const id = partyIds.get(p.ref) ?? `${NEW_PARTY_REF_PREFIX}${p.ref}`;
    (merged.parties as Map<string, { id: string; name: string; type: typeof p.type }>).set(id, {
      id,
      name: p.name,
      type: p.type,
    });
  }
  return merged;
}

/** The operation with new-party references replaced by real ids (at confirm time). */
function withPartyIds(
  op: ParsedTransactionInput,
  ids: ReadonlyMap<string, string>,
): ParsedTransactionInput {
  if (!('partyId' in op)) return op;
  const ref = newRef(op.partyId);
  if (!ref) return op;
  const id = ids.get(ref);
  if (!id) throw new AppError('VALIDATION_ERROR', 'Unknown new party', { ref });
  return { ...op, partyId: id };
}

/** Refuses a new party whose name is already taken in this business. */
async function assertNewPartiesFree(db: Db | Tx, businessId: string, plan: ParsedPlanInput) {
  for (const p of plan.newParties) {
    const existing = await db.party.findFirst({
      where: { businessId, name: { equals: p.name, mode: 'insensitive' } },
      select: { name: true },
    });
    if (existing)
      throw new AppError(
        'CONFLICT',
        `A party named "${existing.name}" already exists. Choose it instead of adding a new one.`,
        { name: existing.name },
      );
  }
}

export async function previewPlan(db: Db, actor: ActorContext, raw: unknown, secret: string) {
  const plan = parseInput(planInputSchema, raw);
  authorize(actor, plan);
  const { businessId } = actor;
  await assertNewPartiesFree(db, businessId, plan);

  const catalog = await planCatalog(db, businessId, plan);
  const plans: PostingPlan[] = plan.operations.map((op) => buildPostingPlan(op, catalog));

  // ── reference data for display ──
  const itemIds = [...new Set(plans.flatMap((p) => p.lines.map((l) => l.itemId)))];
  const godownIds = [
    ...new Set(
      plans.flatMap((p) => p.lines.flatMap((l) => [l.godownId, l.toGodownId ?? l.godownId])),
    ),
  ];
  const unitIds = [
    ...new Set(plans.flatMap((p) => p.lines.flatMap((l) => [l.unitId, l.rateUnitId ?? l.unitId]))),
  ];
  const existingPartyIds = [
    ...new Set(plans.flatMap((p) => (p.partyId && !newRef(p.partyId) ? [p.partyId] : []))),
  ];
  const allDeltas = plans.flatMap((p) => p.stockDeltas);
  const [items, godowns, units, parties, balances, lastCosts] = await Promise.all([
    db.item.findMany({
      where: { businessId, id: { in: itemIds } },
      select: {
        id: true,
        name: true,
        nameHi: true,
        baseUnit: { select: { id: true, code: true } },
      },
    }),
    db.godown.findMany({
      where: { businessId, id: { in: godownIds } },
      select: { id: true, code: true, name: true },
    }),
    db.unit.findMany({
      where: { businessId, id: { in: unitIds } },
      select: { id: true, code: true, kind: true },
    }),
    db.party.findMany({
      where: { businessId, id: { in: existingPartyIds } },
      select: { id: true, name: true, balance: true },
    }),
    allDeltas.length
      ? db.stockBalance.findMany({
          where: {
            businessId,
            OR: allDeltas.map((d) => ({ godownId: d.godownId, itemId: d.itemId })),
          },
        })
      : [],
    latestPurchaseCosts(db, businessId, itemIds),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const godownById = new Map(godowns.map((g) => [g.id, g]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const partyById = new Map(parties.map((p) => [p.id, p]));
  const newByRef = new Map(plan.newParties.map((p) => [p.ref, p]));

  // ── stock and balances, step by step in spoken order ──
  const initial = new Map(balances.map((b) => [stockKey(b.godownId, b.itemId), dec(b.quantity)]));
  const running = new Map(initial);
  const partyRunning = new Map<string, Dec>();
  let requiresOverride = false;
  let canPost = true;

  const operations = plans.map((p, index) => {
    const op = plan.operations[index]!;
    const before = new Map(running);
    const { after, shortfalls } = projectStock(running, p.stockDeltas);
    for (const [k, v] of after) running.set(k, v);
    const override = 'negativeStockOverride' in op && Boolean(op.negativeStockOverride);
    if (shortfalls.length > 0) {
      requiresOverride = true;
      if (!override) canPost = false;
    }

    const ref = newRef(p.partyId ?? undefined);
    const existing = p.partyId && !ref ? partyById.get(p.partyId) : undefined;
    const partyBefore = p.partyId
      ? (partyRunning.get(p.partyId) ?? (existing ? dec(existing.balance) : ZERO))
      : ZERO;
    const partyAfter = partyBefore.plus(p.partyBalanceDelta);
    if (p.partyId) partyRunning.set(p.partyId, partyAfter);
    const isTrade = p.type === 'SALE' || p.type === 'PURCHASE';

    return {
      index,
      type: p.type,
      /** Set when the entry is for an earlier day ("kal becha tha"). */
      occurredAt: op.occurredAt?.toISOString() ?? null,
      party: p.partyId
        ? {
            id: ref ? null : p.partyId,
            ref,
            isNew: Boolean(ref),
            name: ref ? newByRef.get(ref)!.name : (existing?.name ?? ''),
            balanceBefore: money(partyBefore),
            balanceAfter: money(partyAfter),
            directionAfter: balanceDirection(partyAfter),
          }
        : null,
      lines: p.lines.map((l) => {
        const item = itemById.get(l.itemId);
        const size = l.quantity.isZero() ? null : l.quantityBase.div(l.quantity);
        const inputLine = 'lines' in op ? op.lines[l.lineNo - 1] : undefined;
        return {
          lineNo: l.lineNo,
          item: item ? { id: item.id, name: item.name, nameHi: item.nameHi } : null,
          godown: godownById.get(l.godownId) ?? null,
          toGodown: l.toGodownId ? (godownById.get(l.toGodownId) ?? null) : null,
          unit: unitById.get(l.unitId) ?? null,
          quantity: qty(l.quantity),
          quantityBase: qty(l.quantityBase),
          baseUnit: item?.baseUnit.code ?? null,
          /** Base units per one unit for this line (e.g. 20 kg per bori). */
          unitSize: size ? qty(size) : null,
          /** Bags are shown whole: 2.5 bori of 30 kg → 2 bori + 15 kg. */
          packages:
            isPackageUnit(unitById.get(l.unitId)) && l.unitFactor
              ? wholePackages(l.quantityBase, l.unitFactor, item?.baseUnit.code)
              : null,
          customUnitSize: Boolean(inputLine && 'unitSize' in inputLine && inputLine.unitSize),
          rate: l.rate ? money(l.rate) : null,
          rateUnit: l.rateUnitId ? (unitById.get(l.rateUnitId) ?? null) : null,
          amount: money(l.amount),
        };
      }),
      totalAmount: money(p.totalAmount),
      paidAmount: money(p.paidAmount),
      creditAmount: money(isTrade ? p.totalAmount.minus(p.paidAmount) : ZERO),
      paymentMode: p.paymentMode,
      stockEffects: p.stockDeltas.map((d) => {
        const key = stockKey(d.godownId, d.itemId);
        return {
          godown: godownById.get(d.godownId) ?? null,
          item: itemById.get(d.itemId)
            ? { id: d.itemId, name: itemById.get(d.itemId)!.name }
            : null,
          baseUnit: itemById.get(d.itemId)?.baseUnit.code ?? null,
          before: qty(before.get(key) ?? ZERO),
          change: qty(d.delta),
          after: qty(after.get(key) ?? ZERO),
        };
      }),
      warnings: shortfalls.map((s) => ({
        code: 'INSUFFICIENT_STOCK' as const,
        message: `Only ${qty(s.available)} ${itemById.get(s.itemId)?.baseUnit.code ?? ''} of ${
          itemById.get(s.itemId)?.name ?? 'this item'
        } in ${godownById.get(s.godownId)?.code ?? 'the godown'} at this step; ${qty(s.required)} needed`,
        godownId: s.godownId,
        itemId: s.itemId,
        available: qty(s.available),
        required: qty(s.required),
      })),
    };
  });

  // ── whole-plan stock effect ──
  const keys = [...new Set(allDeltas.map((d) => stockKey(d.godownId, d.itemId)))];
  const stockEffects = keys.map((key) => {
    const d = allDeltas.find((x) => stockKey(x.godownId, x.itemId) === key)!;
    const item = itemById.get(d.itemId);
    const b = initial.get(key) ?? ZERO;
    const a = running.get(key) ?? ZERO;
    return {
      godown: godownById.get(d.godownId) ?? null,
      item: item ? { id: item.id, name: item.name } : null,
      baseUnit: item?.baseUnit.code ?? null,
      before: qty(b),
      change: qty(a.minus(b)),
      after: qty(a),
    };
  });

  const summary = planSummary(plans, lastCosts, itemById, unitById);
  const fingerprint = planFingerprint(plan);

  return {
    canPost,
    requiresOverride,
    /** The validated, normalized plan: edit an operation and preview again, or confirm it. */
    input: plan,
    confirm: canPost
      ? {
          previewToken: signToken<PreviewClaims>(
            'preview',
            { bid: businessId, sub: actor.userId, h: fingerprint },
            secret,
            PREVIEW_TTL_SECONDS,
          ),
          expiresInSeconds: PREVIEW_TTL_SECONDS,
          plan,
        }
      : null,
    newParties: plan.newParties,
    operations,
    stockEffects,
    summary,
  };
}

type ItemRef = { id: string; name: string; nameHi: string | null; baseUnit: { code: string } };

/**
 * Totals of the plan, kept apart on purpose: revenue, purchase cost, cost of goods sold,
 * gross profit, cash in/out and udhaar are different things.
 */
function planSummary(
  plans: readonly PostingPlan[],
  lastCosts: ReadonlyMap<string, PurchaseCost>,
  itemById: ReadonlyMap<string, ItemRef>,
  unitById: ReadonlyMap<string, { id: string; code: string; kind: string }>,
) {
  const of = (type: string) => plans.filter((p) => p.type === type);
  const total = (list: PostingPlan[], f: (p: PostingPlan) => Dec) => sum(list.map(f));
  const sales = of('SALE');
  const purchases = of('PURCHASE');

  // Each sale is costed at the latest purchase before it: earlier in this command, else on file.
  const sold = plans.flatMap((p, index) =>
    p.type !== 'SALE'
      ? []
      : p.lines.map((l) => {
          const earlier = plans
            .slice(0, index)
            .map((q, j) => ({ q, j }))
            .filter(({ q }) => q.type === 'PURCHASE' && q.lines.some((x) => x.itemId === l.itemId))
            .at(-1);
          const cost = earlier
            ? purchaseCost(
                earlier.q.lines.filter((x) => x.itemId === l.itemId),
                `step ${earlier.j + 1}`,
              )
            : (lastCosts.get(l.itemId) ?? null);
          return { itemId: l.itemId, quantityBase: l.quantityBase, amount: l.amount, cost, index };
        }),
  );
  const profit = grossProfit(sold);

  // What is left of the goods bought in this command (bought − sold here).
  const bought = new Map<string, { base: Dec; unitId: string; size: Dec }>();
  for (const p of purchases)
    for (const l of p.lines) {
      const prev = bought.get(l.itemId);
      bought.set(l.itemId, {
        base: (prev?.base ?? ZERO).plus(l.quantityBase),
        unitId: prev?.unitId ?? l.unitId,
        size: prev?.size ?? (l.quantity.isZero() ? dec(1) : l.quantityBase.div(l.quantity)),
      });
    }
  const remaining = [...bought].map(([itemId, b]) => {
    const soldBase = sum(sold.filter((s) => s.itemId === itemId).map((s) => s.quantityBase));
    const left = b.base.minus(soldBase);
    const item = itemById.get(itemId);
    return {
      item: item ? { id: item.id, name: item.name, nameHi: item.nameHi } : null,
      purchasedBase: qty(b.base),
      soldBase: qty(soldBase),
      remainingBase: qty(left),
      baseUnit: item?.baseUnit.code ?? null,
      unit: unitById.get(b.unitId) ?? null,
      remainingInUnit: qty(left.div(b.size)),
      remainingPackages: isPackageUnit(unitById.get(b.unitId))
        ? wholePackages(left, b.size, item?.baseUnit.code)
        : null,
    };
  });

  return {
    basis: 'LATEST_PURCHASE_COST' as const,
    purchases: money(total(purchases, (p) => p.totalAmount)),
    sales: money(total(sales, (p) => p.totalAmount)),
    costOfGoodsSold: money(profit.costOfGoodsSold),
    grossProfit: profit.grossProfit ? money(profit.grossProfit) : null,
    profitOnCostedSales: money(profit.profitOnCostedSales),
    complete: profit.complete,
    cashReceived: money(
      total(sales, (p) => p.paidAmount).plus(total(of('PAYMENT_IN'), (p) => p.totalAmount)),
    ),
    cashPaid: money(
      total(purchases, (p) => p.paidAmount).plus(total(of('PAYMENT_OUT'), (p) => p.totalAmount)),
    ),
    udhaarGiven: money(total(sales, (p) => p.totalAmount.minus(p.paidAmount))),
    udhaarTaken: money(total(purchases, (p) => p.totalAmount.minus(p.paidAmount))),
    soldLines: profit.lines.map((l, i) => {
      const item = itemById.get(l.itemId);
      return {
        step: sold[i]!.index + 1,
        item: item ? { id: item.id, name: item.name, nameHi: item.nameHi } : null,
        quantityBase: qty(l.quantityBase),
        baseUnit: item?.baseUnit.code ?? null,
        revenue: money(l.amount),
        costPerBase: l.cost ? money(l.cost.costPerBase) : null,
        costSource: l.cost?.source ?? null,
        costOfGoods: l.costOfGoods ? money(l.costOfGoods) : null,
        profit: l.profit ? money(l.profit) : null,
      };
    }),
    missingCost: profit.missingCostItemIds.map((id) => {
      const item = itemById.get(id);
      return item
        ? { id: item.id, name: item.name, nameHi: item.nameHi }
        : { id, name: id, nameHi: null };
    }),
    remaining,
  };
}

const opKey = (key: string, index: number) => `${key}-${index + 1}`;

/**
 * Posts a previewed plan: new parties first, then each operation in order, all inside one
 * database transaction. A failure anywhere (stock, validation, a name taken meanwhile) rolls
 * back everything. The Idempotency-Key covers the whole plan.
 */
export async function confirmPlan(
  db: Db,
  actor: ActorContext,
  raw: unknown,
  idempotencyKey: string,
  secret: string,
): Promise<{ ids: string[]; replayed: boolean }> {
  const { previewToken, plan } = parseInput(confirmPlanSchema, raw);
  authorize(actor, plan);
  if (idempotencyKey.length > MAX_KEY_LENGTH)
    throw new AppError(
      'VALIDATION_ERROR',
      `Idempotency-Key is too long for a plan (max ${MAX_KEY_LENGTH})`,
    );

  const claims = verifyToken<PreviewClaims>('preview', previewToken, secret);
  if (!claims)
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      'Preview has expired or is invalid. Review it again.',
    );
  if (
    claims.bid !== actor.businessId ||
    claims.sub !== actor.userId ||
    claims.h !== planFingerprint(plan)
  )
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      'The plan differs from what was previewed. Review it again before confirming.',
    );

  const replay = await findPosted(db, actor.businessId, idempotencyKey, plan);
  if (replay) return { ids: replay, replayed: true };

  const occurredAt = plan.occurredAt ?? new Date();
  try {
    const ids = await db.$transaction(
      async (tx) => {
        await assertNewPartiesFree(tx, actor.businessId, plan);
        const partyIds = new Map<string, string>();
        for (const p of plan.newParties) {
          const created = await tx.party.create({
            data: {
              businessId: actor.businessId,
              name: p.name,
              type: p.type,
              aliases: normalizeAliases([p.name, ...p.aliases]),
            },
            select: { id: true },
          });
          partyIds.set(p.ref, created.id);
        }
        const catalog = await planCatalog(tx, actor.businessId, plan, partyIds);
        const posted: string[] = [];
        for (const [index, raw] of plan.operations.entries()) {
          const op = {
            ...withPartyIds(raw, partyIds),
            idempotencyKey: opKey(idempotencyKey, index),
          } as ParsedTransactionInput;
          posted.push(
            await writePosting(
              tx,
              actor,
              op,
              buildPostingPlan(op, catalog),
              op.occurredAt ?? occurredAt,
            ),
          );
        }
        return posted;
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    return { ids, replayed: false };
  } catch (error) {
    if (isUniqueViolation(error, 'idempotencyKey')) {
      const replayed = await findPosted(db, actor.businessId, idempotencyKey, plan);
      if (replayed) return { ids: replayed, replayed: true };
    }
    if (isUniqueViolation(error, 'name'))
      throw new AppError(
        'CONFLICT',
        'A party with that name was just added. Review the plan again.',
      );
    throw error;
  }
}

/** A plan posted earlier with this key, or null. A key reused for another plan is a conflict. */
async function findPosted(
  db: Db,
  businessId: string,
  key: string,
  plan: ParsedPlanInput,
): Promise<string[] | null> {
  const found = await db.transaction.findMany({
    where: {
      businessId,
      idempotencyKey: { in: plan.operations.map((_, i) => opKey(key, i)) },
    },
    select: { id: true, type: true, idempotencyKey: true },
  });
  if (found.length === 0) return null;
  const ordered = plan.operations.map((op, i) => {
    const t = found.find((f) => f.idempotencyKey === opKey(key, i));
    return t && t.type === op.type ? t.id : null;
  });
  if (ordered.some((id) => id === null))
    throw new AppError('CONFLICT', 'This Idempotency-Key was already used for a different plan');
  return ordered as string[];
}

/** Profit of a posted plan, from the stored transactions. */
export function postedPlanProfit(db: Db, businessId: string, ids: string[]) {
  return profitOfSales(db, businessId, { transactionIds: ids });
}
