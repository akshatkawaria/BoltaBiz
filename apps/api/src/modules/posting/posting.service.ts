import { allocate } from '../udhaar/openItems.js';
import { localDate, resolveDueDate, toDateColumn } from '../../domain/businessDate.js';
import {
  postTransactionInputSchema,
  voidTransactionInputSchema,
  type ParsedTransactionInput,
} from '@boltabiz/shared';
import { dec, moneyString, qtyString, ZERO, type Dec } from '../../domain/decimal.js';
import {
  aggregateStockDeltas,
  buildPostingPlan,
  runningBalances,
  type PostingCatalog,
  type PostingPlan,
  type StockDelta,
} from '../../domain/posting.js';
import { buildItemUnitFactors } from '../../domain/units.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { isUniqueViolation } from '../../lib/prismaErrors.js';
import { parseInput } from '../../lib/validation.js';

export type Tx = Prisma.TransactionClient;

const withDetails = {
  lines: { orderBy: { lineNo: 'asc' } },
  movements: true,
  ledgerEntries: true,
} as const;

export type PostedTransaction = Prisma.TransactionGetPayload<{ include: typeof withDetails }>;
export type PostResult = { transaction: PostedTransaction; replayed: boolean };

const TX_OPTIONS = { timeout: 15_000, maxWait: 5_000 } as const;

/** Loads only the items, godowns and parties the input references, scoped to the business. */
export async function loadCatalog(
  db: Db | Tx,
  businessId: string,
  input: ParsedTransactionInput,
): Promise<PostingCatalog> {
  const itemIds = new Set<string>();
  const godownIds = new Set<string>();
  const partyIds = new Set<string>();

  if ('partyId' in input && input.partyId) partyIds.add(input.partyId);
  if ('lines' in input) {
    for (const line of input.lines) {
      itemIds.add(line.itemId);
      if ('godownId' in line) godownIds.add(line.godownId);
      if ('fromGodownId' in line) {
        godownIds.add(line.fromGodownId);
        godownIds.add(line.toGodownId);
      }
    }
  }

  const [items, godowns, parties] = await Promise.all([
    itemIds.size
      ? db.item.findMany({
          where: { businessId, id: { in: [...itemIds] } },
          include: {
            units: { select: { unitId: true, factor: true, isDefault: true, isActive: true } },
          },
        })
      : [],
    godownIds.size
      ? db.godown.findMany({
          where: { businessId, isActive: true, id: { in: [...godownIds] } },
          select: { id: true },
        })
      : [],
    partyIds.size
      ? db.party.findMany({
          where: { businessId, id: { in: [...partyIds] } },
          select: { id: true, name: true, type: true },
        })
      : [],
  ]);

  return {
    items: new Map(
      items.map((item) => [item.id, { ...buildItemUnitFactors(item), isActive: item.isActive }]),
    ),
    godownIds: new Set(godowns.map((g) => g.id)),
    parties: new Map(parties.map((p) => [p.id, p])),
  };
}

/**
 * Applies net stock changes atomically. A decrease without override is a single conditional
 * UPDATE (quantity >= needed), so concurrent sales can never oversell. Returns the keys that
 * ended below zero (only possible with an override).
 */
async function applyStockDeltas(
  tx: Tx,
  businessId: string,
  deltas: readonly StockDelta[],
  allowNegative: boolean,
): Promise<StockDelta[]> {
  const shortfalls: { godownId: string; itemId: string; available: string; required: string }[] =
    [];
  const wentNegative: StockDelta[] = [];

  for (const delta of deltas) {
    const where = { godownId_itemId: { godownId: delta.godownId, itemId: delta.itemId } };

    if (delta.delta.gt(0) || allowNegative) {
      const row = await tx.stockBalance.upsert({
        where,
        create: {
          businessId,
          godownId: delta.godownId,
          itemId: delta.itemId,
          quantity: qtyString(delta.delta),
        },
        update: { quantity: { increment: qtyString(delta.delta) } },
        select: { quantity: true },
      });
      if (delta.delta.lt(0) && dec(row.quantity).lt(0)) wentNegative.push(delta);
      continue;
    }

    const needed = delta.delta.negated();
    const { count } = await tx.stockBalance.updateMany({
      where: {
        businessId,
        godownId: delta.godownId,
        itemId: delta.itemId,
        quantity: { gte: qtyString(needed) },
      },
      data: { quantity: { decrement: qtyString(needed) } },
    });
    if (count === 0) {
      const current = await tx.stockBalance.findUnique({ where, select: { quantity: true } });
      shortfalls.push({
        godownId: delta.godownId,
        itemId: delta.itemId,
        available: qtyString(current ? dec(current.quantity) : ZERO),
        required: qtyString(needed),
      });
    }
  }

  if (shortfalls.length > 0) {
    throw new AppError('INSUFFICIENT_STOCK', 'Not enough stock in the godown', shortfalls);
  }
  return wentNegative;
}

/** Appends ledger entries for one party and updates its cached balance atomically. */
async function applyLedger(
  tx: Tx,
  businessId: string,
  partyId: string,
  transactionId: string,
  occurredAt: Date,
  entries: readonly { type: PostingPlan['ledgerEntries'][number]['type']; amount: Dec }[],
): Promise<void> {
  if (entries.length === 0) return;
  const delta = entries.reduce((acc, e) => acc.plus(e.amount), ZERO);
  // Row-locking increment: concurrent postings for the same party serialize here.
  const party = await tx.party.update({
    where: { businessId_id: { businessId, id: partyId } },
    data: { balance: { increment: moneyString(delta) } },
    select: { balance: true },
  });
  const after = runningBalances(dec(party.balance).minus(delta), entries);
  await tx.ledgerEntry.createMany({
    data: entries.map((entry, i) => ({
      businessId,
      partyId,
      transactionId,
      type: entry.type,
      amount: moneyString(entry.amount),
      balanceAfter: moneyString(after[i]!),
      occurredAt,
    })),
  });
}

/**
 * Writes one planned transaction inside the caller's database transaction: voucher number,
 * stock (atomically checked), the transaction and its lines, movements and party ledger.
 * Returns the new transaction id.
 */
export async function writePosting(
  tx: Tx,
  actor: ActorContext,
  input: ParsedTransactionInput,
  plan: PostingPlan,
  occurredAt: Date,
): Promise<string> {
  const override = 'negativeStockOverride' in input ? input.negativeStockOverride : undefined;
  const { voucherCounter, timezone, defaultPaymentTermDays } = await tx.business.update({
    where: { id: actor.businessId },
    data: { voucherCounter: { increment: 1 } },
    select: { voucherCounter: true, timezone: true, defaultPaymentTermDays: true },
  });
  // A bill left (partly) unpaid gets a due date: the bill's own date or term, else the
  // party's term, else the business default; none of them, no due date.
  const onCredit =
    (plan.type === 'SALE' || plan.type === 'PURCHASE') &&
    plan.partyId !== null &&
    plan.totalAmount.gt(plan.paidAmount);
  const terms = onCredit
    ? resolveDueDate({
        billDate: localDate(occurredAt, timezone),
        dueDate: 'dueDate' in input ? input.dueDate : undefined,
        billTermDays: 'paymentTermDays' in input ? input.paymentTermDays : undefined,
        partyTermDays: (
          await tx.party.findUniqueOrThrow({
            where: { businessId_id: { businessId: actor.businessId, id: plan.partyId! } },
            select: { paymentTermDays: true },
          })
        ).paymentTermDays,
        businessTermDays: defaultPaymentTermDays,
      })
    : { dueDate: null, termDays: null };

  const wentNegative = await applyStockDeltas(
    tx,
    actor.businessId,
    plan.stockDeltas,
    Boolean(override),
  );
  const overrideUsed = override !== undefined && wentNegative.length > 0;

  const txn = await tx.transaction.create({
    data: {
      businessId: actor.businessId,
      voucherNo: voucherCounter,
      type: plan.type,
      occurredAt,
      partyId: plan.partyId,
      totalAmount: moneyString(plan.totalAmount),
      paidAmount: moneyString(plan.paidAmount),
      paymentMode: plan.paymentMode,
      notes: input.notes ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      createdById: actor.userId,
      negativeStockOverride: overrideUsed,
      overrideReason: overrideUsed ? override.reason : null,
      overrideById: overrideUsed ? actor.userId : null,
      dueDate: terms.dueDate ? toDateColumn(terms.dueDate) : null,
      paymentTermDays: terms.termDays,
    },
  });

  const lineIds = new Map<number, string>();
  if (plan.lines.length > 0) {
    const created = await tx.transactionLine.createManyAndReturn({
      data: plan.lines.map((line) => ({
        businessId: actor.businessId,
        transactionId: txn.id,
        lineNo: line.lineNo,
        itemId: line.itemId,
        godownId: line.godownId,
        toGodownId: line.toGodownId,
        unitId: line.unitId,
        quantity: qtyString(line.quantity),
        quantityBase: qtyString(line.quantityBase),
        unitFactor: line.unitFactor ? line.unitFactor.toString() : null,
        rate: line.rate ? moneyString(line.rate) : null,
        rateUnitId: line.rateUnitId,
        amount: moneyString(line.amount),
      })),
      select: { id: true, lineNo: true },
    });
    for (const line of created) lineIds.set(line.lineNo, line.id);
  }

  if (plan.movements.length > 0) {
    await tx.stockMovement.createMany({
      data: plan.movements.map((m) => ({
        businessId: actor.businessId,
        transactionId: txn.id,
        transactionLineId: lineIds.get(m.lineNo) ?? null,
        itemId: m.itemId,
        godownId: m.godownId,
        type: m.type,
        quantityBase: qtyString(m.quantityBase),
        occurredAt,
      })),
    });
  }

  if (plan.partyId) {
    await applyLedger(tx, actor.businessId, plan.partyId, txn.id, occurredAt, plan.ledgerEntries);
  }

  // A payment may settle bills of the same party; what it does not settle is an advance.
  if ((input.type === 'PAYMENT_IN' || input.type === 'PAYMENT_OUT') && input.allocations?.length) {
    await allocate(tx, actor.businessId, actor.userId, txn.id, input.allocations);
  }

  return txn.id;
}

async function findByIdempotencyKey(db: Db, businessId: string, idempotencyKey: string) {
  return db.transaction.findUnique({
    where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
    include: withDetails,
  });
}

/**
 * Posts a business transaction: stock movements, stock balances, ledger entries and the party
 * balance are all written in ONE database transaction, or not at all.
 *
 * This is the only code path that changes stock or money. Callers (manual forms, and AI drafts
 * after the user confirms) must go through it.
 */
export async function postTransaction(
  db: Db,
  actor: ActorContext,
  raw: unknown,
): Promise<PostResult> {
  const input = parseInput(postTransactionInputSchema, raw);

  const override = 'negativeStockOverride' in input ? input.negativeStockOverride : undefined;
  if (override && actor.role !== 'OWNER') {
    throw new AppError('FORBIDDEN', 'Only the owner can allow stock to go below zero');
  }

  if (input.idempotencyKey) {
    const existing = await findByIdempotencyKey(db, actor.businessId, input.idempotencyKey);
    if (existing) return { transaction: existing, replayed: true };
  }

  const plan = buildPostingPlan(input, await loadCatalog(db, actor.businessId, input));
  const occurredAt = input.occurredAt ?? new Date();

  try {
    const transaction = await db.$transaction(async (tx) => {
      const id = await writePosting(tx, actor, input, plan, occurredAt);
      return tx.transaction.findUniqueOrThrow({ where: { id }, include: withDetails });
    }, TX_OPTIONS);

    return { transaction, replayed: false };
  } catch (error) {
    // Two identical requests raced: the loser returns the winner's result.
    if (input.idempotencyKey && isUniqueViolation(error, 'idempotencyKey')) {
      const existing = await findByIdempotencyKey(db, actor.businessId, input.idempotencyKey);
      if (existing) return { transaction: existing, replayed: true };
    }
    throw error;
  }
}

/**
 * Voids a posted transaction by appending reversal stock movements and ledger entries.
 * Nothing is deleted or edited except the transaction's status. Owner only.
 * A void that would take stock below zero (e.g. voiding a purchase whose goods were sold)
 * is refused.
 */
export async function voidTransaction(
  db: Db,
  actor: ActorContext,
  raw: unknown,
): Promise<PostedTransaction> {
  const input = parseInput(voidTransactionInputSchema, raw);
  if (actor.role !== 'OWNER')
    throw new AppError('FORBIDDEN', 'Only the owner can void a transaction');

  return db.$transaction(async (tx) => {
    const target = await tx.transaction.findUnique({
      where: { businessId_id: { businessId: actor.businessId, id: input.transactionId } },
      select: { type: true },
    });
    if (target?.type === 'STOCK_ADJUSTMENT') {
      // Undoing an audit adjustment would silently discard a physical count.
      throw new AppError(
        'CONFLICT',
        'Stock audit adjustments cannot be voided; run a new stock audit to correct them',
      );
    }
    // Claims the row first, so two concurrent voids cannot both succeed.
    const { count } = await tx.transaction.updateMany({
      where: { businessId: actor.businessId, id: input.transactionId, status: 'POSTED' },
      data: {
        status: 'VOID',
        voidedAt: new Date(),
        voidedById: actor.userId,
        voidReason: input.reason,
      },
    });
    if (count === 0) {
      const exists = await tx.transaction.findUnique({
        where: { businessId_id: { businessId: actor.businessId, id: input.transactionId } },
        select: { status: true },
      });
      if (!exists) throw new AppError('NOT_FOUND', 'Transaction not found');
      throw new AppError('CONFLICT', 'Transaction is already void');
    }

    const original = await tx.transaction.findUniqueOrThrow({
      where: { id: input.transactionId },
      include: { movements: true, ledgerEntries: { orderBy: { createdAt: 'asc' } } },
    });
    const occurredAt = new Date();

    const reversals = original.movements.map((m) => ({
      lineNo: 0,
      transactionLineId: m.transactionLineId,
      itemId: m.itemId,
      godownId: m.godownId,
      type: 'REVERSAL' as const,
      quantityBase: dec(m.quantityBase).negated(),
    }));
    await applyStockDeltas(tx, actor.businessId, aggregateStockDeltas(reversals), false);
    if (reversals.length > 0) {
      await tx.stockMovement.createMany({
        data: reversals.map((r) => ({
          businessId: actor.businessId,
          transactionId: original.id,
          transactionLineId: r.transactionLineId,
          itemId: r.itemId,
          godownId: r.godownId,
          type: r.type,
          quantityBase: qtyString(r.quantityBase),
          occurredAt,
        })),
      });
    }

    if (original.partyId && original.ledgerEntries.length > 0) {
      await applyLedger(
        tx,
        actor.businessId,
        original.partyId,
        original.id,
        occurredAt,
        original.ledgerEntries.map((e) => ({
          type: 'REVERSAL' as const,
          amount: dec(e.amount).negated(),
        })),
      );
    }

    return tx.transaction.findUniqueOrThrow({ where: { id: original.id }, include: withDetails });
  }, TX_OPTIONS);
}

export type AdjustmentLine = { itemId: string; baseUnitId: string; deltaBase: Dec };

/**
 * Posts the differences found by an approved stock audit as ONE auditable STOCK_ADJUSTMENT
 * transaction with AUDIT_ADJUSTMENT movements. Runs inside the caller's database transaction
 * so the audit and the adjustment commit together. Balances change only through the same
 * atomic updates as every other posting; history is appended, never rewritten.
 *
 * Returns the transaction id and each item's balance before and after.
 */
export async function postStockAdjustment(
  tx: Tx,
  actor: ActorContext,
  input: { godownId: string; lines: readonly AdjustmentLine[]; notes: string; occurredAt: Date },
): Promise<{ transactionId: string; balances: Map<string, { before: Dec; after: Dec }> }> {
  if (actor.role !== 'OWNER') {
    throw new AppError('FORBIDDEN', 'Only the owner can approve stock adjustments');
  }
  const lines = input.lines.filter((l) => !l.deltaBase.isZero());
  if (lines.length === 0) throw new AppError('VALIDATION_ERROR', 'Nothing to adjust');

  const { voucherCounter } = await tx.business.update({
    where: { id: actor.businessId },
    data: { voucherCounter: { increment: 1 } },
    select: { voucherCounter: true },
  });

  // Count-based adjustments must not create negative stock (e.g. goods sold after counting
  // beyond what was counted): that means the count is stale and should be redone.
  await applyStockDeltas(
    tx,
    actor.businessId,
    lines.map((l) => ({ godownId: input.godownId, itemId: l.itemId, delta: l.deltaBase })),
    false,
  );

  const after = await tx.stockBalance.findMany({
    where: {
      businessId: actor.businessId,
      godownId: input.godownId,
      itemId: { in: lines.map((l) => l.itemId) },
    },
    select: { itemId: true, quantity: true },
  });
  const balances = new Map(
    lines.map((l) => {
      const a = dec(after.find((b) => b.itemId === l.itemId)?.quantity ?? 0);
      return [l.itemId, { before: a.minus(l.deltaBase), after: a }];
    }),
  );

  const txn = await tx.transaction.create({
    data: {
      businessId: actor.businessId,
      voucherNo: voucherCounter,
      type: 'STOCK_ADJUSTMENT',
      occurredAt: input.occurredAt,
      notes: input.notes,
      createdById: actor.userId,
    },
  });
  const created = await tx.transactionLine.createManyAndReturn({
    data: lines.map((l, i) => ({
      businessId: actor.businessId,
      transactionId: txn.id,
      lineNo: i + 1,
      itemId: l.itemId,
      godownId: input.godownId,
      unitId: l.baseUnitId,
      quantity: qtyString(l.deltaBase.abs()),
      quantityBase: qtyString(l.deltaBase.abs()),
    })),
    select: { id: true, lineNo: true },
  });
  await tx.stockMovement.createMany({
    data: lines.map((l, i) => ({
      businessId: actor.businessId,
      transactionId: txn.id,
      transactionLineId: created.find((c) => c.lineNo === i + 1)?.id ?? null,
      itemId: l.itemId,
      godownId: input.godownId,
      type: 'AUDIT_ADJUSTMENT' as const,
      quantityBase: qtyString(l.deltaBase),
      occurredAt: input.occurredAt,
    })),
  });
  return { transactionId: txn.id, balances };
}
