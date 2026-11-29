import { createHash } from 'node:crypto';
import { isPackageUnit, wholePackages } from '../../domain/units.js';
import {
  confirmTransactionSchema,
  IDEMPOTENCY_KEY_PATTERN,
  postTransactionInputSchema,
  type ParsedTransactionInput,
} from '@boltabiz/shared';
import { dec, ZERO } from '../../domain/decimal.js';
import { buildPostingPlan, projectStock, stockKey } from '../../domain/posting.js';
import type { TransactionType } from '../../generated/prisma/client.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { signToken, verifyToken } from '../../lib/tokens.js';
import { parseInput } from '../../lib/validation.js';
import { balanceDirection, money, qty } from '../catalog/catalog.dto.js';
import { loadCatalog, postTransaction } from '../posting/posting.service.js';
import { previewUdhaar } from '../udhaar/udhaarPreview.js';

/**
 * Two-step workflow over the Phase 1 posting engine:
 *
 *   1. preview  — validate, plan with the SAME pure functions the poster uses, and show the
 *                 effect on stock and udhaar. Writes nothing. Returns a signed preview token.
 *   2. confirm  — requires that token for the identical input plus an Idempotency-Key, then calls
 *                 postTransaction(), which re-checks stock atomically.
 *
 * Nothing here calculates stock or money itself.
 */

export const PREVIEW_TTL_SECONDS = 15 * 60;
const OWNER_ONLY_TYPES: readonly TransactionType[] = ['OPENING_STOCK', 'OPENING_BALANCE'];

type PreviewClaims = { bid: string; sub: string; h: string };

/** Stable fingerprint of what will be posted (idempotency key excluded). */
export function inputFingerprint(input: ParsedTransactionInput): string {
  const { idempotencyKey: _ignored, ...rest } = input;
  return createHash('sha256').update(JSON.stringify(rest)).digest('base64url');
}

function authorize(
  actor: ActorContext,
  input: ParsedTransactionInput,
  allowed: readonly TransactionType[],
) {
  if (!allowed.includes(input.type)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `This endpoint does not accept ${input.type} transactions`,
    );
  }
  if (OWNER_ONLY_TYPES.includes(input.type) && actor.role !== 'OWNER') {
    throw new AppError('FORBIDDEN', 'Only the owner can enter opening stock or balances');
  }
  if ('negativeStockOverride' in input && input.negativeStockOverride && actor.role !== 'OWNER') {
    throw new AppError('FORBIDDEN', 'Only the owner can allow stock to go below zero');
  }
}

/** Accepts `{ ...input }` and fills in `type` for single-type endpoints such as /sales. */
function withDefaultType(raw: unknown, allowed: readonly TransactionType[]): unknown {
  if (allowed.length === 1 && raw && typeof raw === 'object' && !('type' in raw)) {
    return { ...raw, type: allowed[0] };
  }
  return raw;
}

export async function previewTransaction(
  db: Db,
  actor: ActorContext,
  raw: unknown,
  secret: string,
  allowed: readonly TransactionType[],
) {
  const input = parseInput(postTransactionInputSchema, withDefaultType(raw, allowed));
  authorize(actor, input, allowed);
  const { businessId } = actor;

  const plan = buildPostingPlan(input, await loadCatalog(db, businessId, input));

  const itemIds = [...new Set(plan.lines.map((l) => l.itemId))];
  const godownIds = [
    ...new Set(plan.lines.flatMap((l) => [l.godownId, l.toGodownId ?? l.godownId])),
  ];
  const [items, godowns, balances, party] = await Promise.all([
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
    plan.stockDeltas.length
      ? db.stockBalance.findMany({
          where: {
            businessId,
            OR: plan.stockDeltas.map((d) => ({ godownId: d.godownId, itemId: d.itemId })),
          },
        })
      : [],
    plan.partyId
      ? db.party.findUniqueOrThrow({ where: { businessId_id: { businessId, id: plan.partyId } } })
      : null,
  ]);
  const unitIds = [...new Set(plan.lines.flatMap((l) => [l.unitId, l.rateUnitId ?? l.unitId]))];
  const units = await db.unit.findMany({
    where: { businessId, id: { in: unitIds } },
    select: { id: true, code: true, kind: true },
  });

  const itemById = new Map(items.map((i) => [i.id, i]));
  const godownById = new Map(godowns.map((g) => [g.id, g]));
  const unitById = new Map(units.map((u) => [u.id, u]));

  const current = new Map(balances.map((b) => [stockKey(b.godownId, b.itemId), dec(b.quantity)]));
  const { after, shortfalls } = projectStock(current, plan.stockDeltas);

  const overrideRequested =
    'negativeStockOverride' in input && Boolean(input.negativeStockOverride);
  const requiresOverride = shortfalls.length > 0;
  const canPost = !requiresOverride || overrideRequested;

  const partyBefore = party ? dec(party.balance) : ZERO;
  const partyAfter = partyBefore.plus(plan.partyBalanceDelta);

  const udhaar = await previewUdhaar(db, businessId, input, plan, party);

  const fingerprint = inputFingerprint(input);
  const { idempotencyKey: _key, ...normalizedInput } = input;

  return {
    canPost,
    requiresOverride,
    /** The validated, normalized input: edit it and preview again, or post it via `confirm`. */
    input: normalizedInput,
    /** Send back with the exact `confirm.transaction` to post. Null when posting would fail. */
    confirm: canPost
      ? {
          previewToken: signToken<PreviewClaims>(
            'preview',
            { bid: businessId, sub: actor.userId, h: fingerprint },
            secret,
            PREVIEW_TTL_SECONDS,
          ),
          expiresInSeconds: PREVIEW_TTL_SECONDS,
          transaction: normalizedInput,
        }
      : null,
    transaction: {
      type: plan.type,
      occurredAt: (input.occurredAt ?? null)?.toISOString() ?? null,
      party: party && {
        id: party.id,
        name: party.name,
        balanceBefore: money(partyBefore),
        balanceAfter: money(partyAfter),
        directionAfter: balanceDirection(partyAfter),
      },
      lines: plan.lines.map((l) => ({
        lineNo: l.lineNo,
        item: itemById.get(l.itemId) ?? null,
        godown: godownById.get(l.godownId) ?? null,
        toGodown: l.toGodownId ? (godownById.get(l.toGodownId) ?? null) : null,
        unit: unitById.get(l.unitId) ?? null,
        quantity: qty(l.quantity),
        quantityBase: qty(l.quantityBase),
        /** Bags are shown whole: 2.5 bori of 30 kg → 2 bori + 15 kg. */
        packages:
          isPackageUnit(unitById.get(l.unitId)) && l.unitFactor
            ? wholePackages(l.quantityBase, l.unitFactor, itemById.get(l.itemId)?.baseUnit.code)
            : null,
        rate: l.rate ? money(l.rate) : null,
        rateUnit: l.rateUnitId ? (unitById.get(l.rateUnitId) ?? null) : null,
        amount: money(l.amount),
      })),
      totalAmount: money(plan.totalAmount),
      paidAmount: money(plan.paidAmount),
      creditAmount: money(
        plan.type === 'SALE' || plan.type === 'PURCHASE'
          ? plan.totalAmount.minus(plan.paidAmount)
          : ZERO,
      ),
      paymentMode: plan.paymentMode,
    },
    stockEffects: plan.stockDeltas.map((d) => {
      const key = stockKey(d.godownId, d.itemId);
      const item = itemById.get(d.itemId);
      return {
        godown: godownById.get(d.godownId) ?? null,
        item: item ? { id: item.id, name: item.name } : null,
        baseUnit: item?.baseUnit.code ?? null,
        before: qty(current.get(key) ?? ZERO),
        change: qty(d.delta),
        after: qty(after.get(key) ?? ZERO),
      };
    }),
    /** Due date of a credit bill; how a payment settles bills (the rest stays on account). */
    udhaar,
    ledgerEffects: plan.ledgerEntries.map((e) => ({ type: e.type, amount: money(e.amount) })),
    warnings: shortfalls.map((s) => ({
      code: 'INSUFFICIENT_STOCK' as const,
      message: `Only ${qty(s.available)} ${itemById.get(s.itemId)?.baseUnit.code ?? ''} of ${
        itemById.get(s.itemId)?.name ?? 'this item'
      } in ${godownById.get(s.godownId)?.code ?? 'the godown'}; ${qty(s.required)} needed`,
      godownId: s.godownId,
      itemId: s.itemId,
      available: qty(s.available),
      required: qty(s.required),
    })),
  };
}

export function readIdempotencyKey(header: string | string[] | undefined): string {
  const key = Array.isArray(header) ? header[0] : header;
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'An Idempotency-Key header (8–100 letters, digits, "-" or "_") is required to post a transaction',
    );
  }
  return key;
}

/** Posts a previously previewed transaction. Returns the posted id and whether it was a replay. */
export async function confirmTransaction(
  db: Db,
  actor: ActorContext,
  raw: unknown,
  idempotencyKey: string,
  secret: string,
  allowed: readonly TransactionType[],
): Promise<{ id: string; replayed: boolean }> {
  const body =
    raw && typeof raw === 'object' && 'transaction' in raw
      ? { ...raw, transaction: withDefaultType(raw.transaction, allowed) }
      : raw;
  const { previewToken, transaction: input } = parseInput(confirmTransactionSchema, body);
  authorize(actor, input, allowed);

  const claims = verifyToken<PreviewClaims>('preview', previewToken, secret);
  if (!claims) {
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      'Preview has expired or is invalid. Review the transaction again.',
    );
  }
  if (
    claims.bid !== actor.businessId ||
    claims.sub !== actor.userId ||
    claims.h !== inputFingerprint(input)
  ) {
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      'The transaction differs from what was previewed. Review it again before confirming.',
    );
  }

  const result = await postTransaction(db, actor, { ...input, idempotencyKey });

  // A replayed key must refer to the same transaction, not silently return a different one.
  if (result.replayed) {
    const sameParty =
      (result.transaction.partyId ?? undefined) ===
      ('partyId' in input ? input.partyId : undefined);
    if (result.transaction.type !== input.type || !sameParty) {
      throw new AppError(
        'CONFLICT',
        'This Idempotency-Key was already used for a different transaction',
      );
    }
  }
  return { id: result.transaction.id, replayed: result.replayed };
}
