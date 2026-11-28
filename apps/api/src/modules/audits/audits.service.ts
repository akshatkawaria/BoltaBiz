import {
  approveAuditSchema,
  auditListQuerySchema,
  cancelAuditSchema,
  createAuditSchema,
  recordCountsSchema,
} from '@boltabiz/shared';
import type { z } from 'zod';
import {
  assertCountUnit,
  countStatus,
  evaluateCount,
  inAllUnits,
  missingReasons,
} from '../../domain/audit.js';
import { dec, qtyString, ZERO, type Dec } from '../../domain/decimal.js';
import { buildItemUnitFactors, isPackageUnit, type ItemUnitFactors } from '../../domain/units.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { isUniqueViolation } from '../../lib/prismaErrors.js';
import { parseInput } from '../../lib/validation.js';
import { postStockAdjustment } from '../posting/posting.service.js';

const TX_OPTIONS = { timeout: 15_000, maxWait: 5_000 } as const;

function requireOwner(actor: ActorContext, what: string): void {
  if (actor.role !== 'OWNER') throw new AppError('FORBIDDEN', `Only the owner can ${what}`);
}

async function findAudit(db: Db, businessId: string, id: string) {
  const audit = await db.stockAudit.findUnique({ where: { businessId_id: { businessId, id } } });
  if (!audit) throw new AppError('NOT_FOUND', 'Stock audit not found');
  return audit;
}

function assertDraft(audit: { status: string }): void {
  if (audit.status !== 'DRAFT') {
    throw new AppError('CONFLICT', `This audit is already ${audit.status.toLowerCase()}`);
  }
}

// ───────────── create / list ─────────────

export async function createAudit(db: Db, actor: ActorContext, raw: unknown) {
  const input = parseInput(createAuditSchema, raw);
  const godown = await db.godown.findUnique({
    where: { businessId_id: { businessId: actor.businessId, id: input.godownId } },
  });
  if (!godown || !godown.isActive) throw new AppError('VALIDATION_ERROR', 'Unknown godown');
  try {
    return await db.stockAudit.create({
      data: {
        businessId: actor.businessId,
        godownId: godown.id,
        notes: input.notes ?? null,
        createdById: actor.userId,
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // One open audit per godown: point the user at the one already in progress.
    const open = await db.stockAudit.findFirst({
      where: { businessId: actor.businessId, godownId: godown.id, status: 'DRAFT' },
      select: { id: true },
    });
    throw new AppError('CONFLICT', `An audit of ${godown.code} is already in progress`, {
      auditId: open?.id,
    });
  }
}

export async function listAudits(db: Db, businessId: string, raw: unknown) {
  const query = parseInput(auditListQuerySchema, raw);
  const audits = await db.stockAudit.findMany({
    where: {
      businessId,
      ...(query.status && { status: query.status }),
      ...(query.godownId && { godownId: query.godownId }),
    },
    include: {
      godown: { select: { id: true, code: true, name: true } },
      createdBy: { select: { id: true, name: true } },
      lines: { select: { varianceBase: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return audits.map((a) => ({
    id: a.id,
    status: a.status,
    godown: a.godown,
    createdBy: a.createdBy,
    createdAt: a.createdAt.toISOString(),
    approvedAt: a.approvedAt?.toISOString() ?? null,
    counted: a.lines.length,
    differences: a.lines.filter((l) => !dec(l.varianceBase).isZero()).length,
  }));
}

// ───────────── counting ─────────────

async function itemFactors(db: Db, businessId: string, itemIds: string[]) {
  const items = await db.item.findMany({
    where: { businessId, id: { in: itemIds } },
    include: { units: { select: { unitId: true, factor: true, isDefault: true, isActive: true } } },
  });
  return new Map(items.map((i) => [i.id, { item: i, factors: buildItemUnitFactors(i) }]));
}

/**
 * Records (or re-records) physical counts. The recorded stock is snapshotted at the moment of
 * counting, so sales made while counting continues do not distort the difference.
 */
export async function recordCounts(db: Db, actor: ActorContext, auditId: string, raw: unknown) {
  const input = parseInput(recordCountsSchema, raw);
  const audit = await findAudit(db, actor.businessId, auditId);
  assertDraft(audit);

  const catalog = await itemFactors(
    db,
    actor.businessId,
    input.lines.map((l) => l.itemId),
  );
  for (const line of input.lines) {
    const entry = catalog.get(line.itemId);
    if (!entry || !entry.item.isActive) {
      throw new AppError('VALIDATION_ERROR', 'Unknown product', { itemId: line.itemId });
    }
    assertCountUnit(entry.factors, line.unitId); // ambiguous/unknown units are rejected
  }

  const countedAt = new Date();
  await db.$transaction(async (tx) => {
    const balances = await tx.stockBalance.findMany({
      where: {
        businessId: actor.businessId,
        godownId: audit.godownId,
        itemId: { in: input.lines.map((l) => l.itemId) },
      },
      select: { itemId: true, quantity: true },
    });
    for (const line of input.lines) {
      const factors = catalog.get(line.itemId)!.factors;
      const expected = dec(balances.find((b) => b.itemId === line.itemId)?.quantity ?? 0);
      const result = evaluateCount(factors, line.quantity, line.unitId, expected);
      const data = {
        countedQuantity: line.quantity,
        countedUnitId: line.unitId,
        countedBase: qtyString(result.countedBase),
        expectedBase: qtyString(result.expectedBase),
        varianceBase: qtyString(result.varianceBase),
        source: input.source,
        voiceText: input.source === 'VOICE' ? (input.voiceText ?? null) : null,
        countedById: actor.userId,
        countedAt,
      };
      await tx.stockAuditLine.upsert({
        where: { auditId_itemId: { auditId: audit.id, itemId: line.itemId } },
        create: { businessId: actor.businessId, auditId: audit.id, itemId: line.itemId, ...data },
        update: data,
      });
    }
  }, TX_OPTIONS);
  return getAuditView(db, actor.businessId, audit.id);
}

export async function removeCount(db: Db, actor: ActorContext, auditId: string, itemId: string) {
  const audit = await findAudit(db, actor.businessId, auditId);
  assertDraft(audit);
  const { count } = await db.stockAuditLine.deleteMany({
    where: { businessId: actor.businessId, auditId: audit.id, itemId },
  });
  if (count === 0) throw new AppError('NOT_FOUND', 'No count recorded for this product');
  return getAuditView(db, actor.businessId, audit.id);
}

// ───────────── approval / cancellation ─────────────

/**
 * Owner approval: requires a reason for every difference, then posts ONE STOCK_ADJUSTMENT
 * transaction (via the posting engine) and freezes the audit, all in a single database
 * transaction. A repeated or concurrent approval finds the audit no longer DRAFT and fails
 * with CONFLICT, so differences can never be applied twice.
 */
export async function approveAudit(db: Db, actor: ActorContext, auditId: string, raw: unknown) {
  requireOwner(actor, 'approve stock adjustments');
  const input = parseInput(approveAuditSchema, raw);
  const reasons = new Map(input.reasons.map((r) => [r.itemId, r.reason]));

  await db.$transaction(async (tx) => {
    // Lock the audit row; a second approver waits here, then sees it is no longer DRAFT.
    const { count } = await tx.stockAudit.updateMany({
      where: { businessId: actor.businessId, id: auditId, status: 'DRAFT' },
      data: { updatedAt: new Date() },
    });
    if (count === 0) {
      const existing = await tx.stockAudit.findUnique({
        where: { businessId_id: { businessId: actor.businessId, id: auditId } },
      });
      if (!existing) throw new AppError('NOT_FOUND', 'Stock audit not found');
      assertDraft(existing);
    }
    const audit = await tx.stockAudit.findUniqueOrThrow({
      where: { id: auditId },
      include: { godown: true, lines: { include: { item: true } } },
    });
    if (audit.lines.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Record at least one count before approving');
    }
    const missing = missingReasons(audit.lines, reasons);
    if (missing.length > 0) {
      throw new AppError('VALIDATION_ERROR', 'Give a reason for every difference', {
        itemIds: missing,
      });
    }

    const now = new Date();
    const adjusting = audit.lines.filter((l) => !dec(l.varianceBase).isZero());
    let adjustmentTransactionId: string | null = null;
    let balances = new Map<string, { before: Dec; after: Dec }>();
    if (adjusting.length > 0) {
      const result = await postStockAdjustment(tx, actor, {
        godownId: audit.godownId,
        occurredAt: now,
        notes: `Stock audit of ${audit.godown.code} (${audit.id})`,
        lines: adjusting.map((l) => ({
          itemId: l.itemId,
          baseUnitId: l.item.baseUnitId,
          deltaBase: dec(l.varianceBase),
        })),
      });
      adjustmentTransactionId = result.transactionId;
      balances = result.balances;
    }

    // Matching lines: record the balance as it stands, unchanged.
    const unchanged = await tx.stockBalance.findMany({
      where: {
        businessId: actor.businessId,
        godownId: audit.godownId,
        itemId: { in: audit.lines.filter((l) => !balances.has(l.itemId)).map((l) => l.itemId) },
      },
    });
    for (const line of audit.lines) {
      const b = balances.get(line.itemId) ?? {
        before: dec(unchanged.find((u) => u.itemId === line.itemId)?.quantity ?? ZERO),
        after: dec(unchanged.find((u) => u.itemId === line.itemId)?.quantity ?? ZERO),
      };
      await tx.stockAuditLine.update({
        where: { id: line.id },
        data: {
          reason: reasons.get(line.itemId)?.trim() || null,
          balanceBefore: qtyString(b.before),
          balanceAfter: qtyString(b.after),
        },
      });
    }

    // Freezing last: after this the database rejects any change to the audit or its lines.
    await tx.stockAudit.update({
      where: { id: audit.id },
      data: {
        status: 'APPROVED',
        approvedById: actor.userId,
        approvedAt: now,
        adjustmentTransactionId,
      },
    });
  }, TX_OPTIONS);

  return getAuditView(db, actor.businessId, auditId);
}

export async function cancelAudit(db: Db, actor: ActorContext, auditId: string, raw: unknown) {
  requireOwner(actor, 'cancel a stock audit');
  const input = parseInput(cancelAuditSchema, raw);
  const { count } = await db.stockAudit.updateMany({
    where: { businessId: actor.businessId, id: auditId, status: 'DRAFT' },
    data: {
      status: 'CANCELLED',
      cancelledById: actor.userId,
      cancelledAt: new Date(),
      cancelReason: input.reason,
    },
  });
  if (count === 0) assertDraft(await findAudit(db, actor.businessId, auditId));
  return getAuditView(db, actor.businessId, auditId);
}

// ───────────── view and reconciliation report ─────────────

export async function getAuditView(db: Db, businessId: string, auditId: string) {
  const audit = await db.stockAudit.findUnique({
    where: { businessId_id: { businessId, id: auditId } },
    include: {
      godown: { select: { id: true, code: true, name: true, nameHi: true } },
      createdBy: { select: { id: true, name: true } },
      approvedBy: { select: { id: true, name: true } },
      cancelledBy: { select: { id: true, name: true } },
      adjustmentTransaction: { select: { id: true, voucherNo: true } },
      lines: {
        include: {
          item: {
            include: {
              units: { select: { unitId: true, factor: true, isDefault: true, isActive: true } },
            },
          },
          countedUnit: { select: { id: true, code: true } },
          countedBy: { select: { id: true, name: true } },
        },
        orderBy: { item: { name: 'asc' } },
      },
    },
  });
  if (!audit) throw new AppError('NOT_FOUND', 'Stock audit not found');

  const [units, current, previous] = await Promise.all([
    db.unit.findMany({ where: { businessId }, select: { id: true, code: true, kind: true } }),
    db.stockBalance.findMany({
      where: {
        businessId,
        godownId: audit.godownId,
        itemId: { in: audit.lines.map((l) => l.itemId) },
      },
      select: { itemId: true, quantity: true },
    }),
    // For investigating: movements since the godown's previous approved audit.
    db.stockAudit.findFirst({
      where: {
        businessId,
        godownId: audit.godownId,
        status: 'APPROVED',
        approvedAt: { lt: audit.createdAt },
      },
      orderBy: { approvedAt: 'desc' },
      select: { id: true, approvedAt: true },
    }),
  ]);
  const unitCodes = new Map(units.map((u) => [u.id, u.code]));
  const packageUnits = new Set(units.filter(isPackageUnit).map((u) => u.id));

  const lines = audit.lines.map((l) => {
    const factors: ItemUnitFactors = buildItemUnitFactors(l.item);
    const show = (base: Dec | string) => ({
      base: qtyString(dec(base)),
      inUnits: inAllUnits(factors, base, unitCodes, packageUnits),
    });
    const variance = dec(l.varianceBase);
    const now = dec(current.find((c) => c.itemId === l.itemId)?.quantity ?? ZERO);
    return {
      id: l.id,
      item: { id: l.item.id, name: l.item.name, nameHi: l.item.nameHi },
      baseUnit: unitCodes.get(l.item.baseUnitId) ?? '',
      counted: {
        quantity: qtyString(dec(l.countedQuantity)),
        unit: l.countedUnit,
        ...show(l.countedBase),
      },
      expectedAtCount: show(l.expectedBase),
      variance: show(variance),
      status: countStatus(variance),
      source: l.source,
      voiceText: l.voiceText,
      countedBy: l.countedBy,
      countedAt: l.countedAt.toISOString(),
      /** Live balance now; differs from expectedAtCount if stock moved after counting. */
      currentBalance: show(now),
      /** What the balance will become on approval (current + difference). */
      projectedAfter: show(now.plus(variance)),
      reason: l.reason,
      balanceBefore: l.balanceBefore === null ? null : show(l.balanceBefore),
      balanceAfter: l.balanceAfter === null ? null : show(l.balanceAfter),
    };
  });

  return {
    id: audit.id,
    status: audit.status,
    godown: audit.godown,
    notes: audit.notes,
    createdBy: audit.createdBy,
    createdAt: audit.createdAt.toISOString(),
    approvedBy: audit.approvedBy,
    approvedAt: audit.approvedAt?.toISOString() ?? null,
    cancelledBy: audit.cancelledBy,
    cancelledAt: audit.cancelledAt?.toISOString() ?? null,
    cancelReason: audit.cancelReason,
    adjustmentTransaction: audit.adjustmentTransaction,
    previousAuditAt: previous?.approvedAt?.toISOString() ?? null,
    summary: {
      counted: lines.length,
      matched: lines.filter((l) => l.status === 'MATCH').length,
      short: lines.filter((l) => l.status === 'SHORT').length,
      excess: lines.filter((l) => l.status === 'EXCESS').length,
    },
    lines,
  };
}

export type AuditView = Awaited<ReturnType<typeof getAuditView>>;
export type AuditListQuery = z.input<typeof auditListQuerySchema>;
