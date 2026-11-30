import { toAiPlan, TRANSACTION_TYPES, voiceInterpretRequestSchema } from '@boltabiz/shared';
import { dec, ZERO } from '../../domain/decimal.js';
import {
  buildItemUnitFactors,
  factorFor,
  fromBaseQuantity,
  isPackageUnit,
  toBaseQuantity,
  wholePackages,
} from '../../domain/units.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import { IST_OFFSET_MS } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { qty } from '../catalog/catalog.dto.js';
import { previewPlan } from '../plans/plans.service.js';
import { profitForPeriod } from '../plans/profit.service.js';
import { answerBalance, answerStock } from '../plans/questions.service.js';
import { previewTransaction } from '../transactions/transactions.workflow.js';
import type { TransactionExtractor } from './extractor.js';
import type { ExtractionHints } from './prompt.js';
import { resolvePlan, type CatalogSnapshot } from './resolve.js';

/** A plan (and one confirmation) holds at most this many steps. */
const MAX_PLAN_STEPS = 10;

export type VoiceDeps = { extractor: TransactionExtractor | null; secret: string };

export async function loadSnapshot(db: Db, businessId: string): Promise<CatalogSnapshot> {
  const [units, items, godowns, parties] = await Promise.all([
    db.unit.findMany({
      where: { businessId },
      select: { id: true, code: true, name: true, nameHi: true, aliases: true, kind: true },
    }),
    db.item.findMany({
      where: { businessId },
      select: {
        id: true,
        name: true,
        nameHi: true,
        aliases: true,
        isActive: true,
        baseUnitId: true,
        units: { select: { unitId: true, factor: true, isDefault: true, isActive: true } },
      },
    }),
    db.godown.findMany({
      where: { businessId },
      select: { id: true, code: true, name: true, nameHi: true, isActive: true },
    }),
    db.party.findMany({
      where: { businessId },
      select: { id: true, name: true, type: true, aliases: true },
    }),
  ]);
  return {
    units,
    items: items.map((i) => ({
      ...i,
      units: i.units.map((u) => ({ ...u, factor: u.factor.toString() })),
    })),
    godowns,
    parties,
  };
}

/** Catalog words that help the model spell things. Party names are NOT sent to the AI. */
function hintsFrom(s: CatalogSnapshot): ExtractionHints {
  return {
    items: s.items
      .filter((i) => i.isActive)
      .map((i) => [i.name, i.nameHi].filter(Boolean).join(' / ')),
    units: s.units.map((u) => [u.code, u.nameHi].filter(Boolean).join(' / ')),
    godowns: s.godowns.filter((g) => g.isActive).map((g) => `${g.code} (${g.name})`),
    today: istToday(),
  };
}

/** "Saturday 2026-11-28": the business day in India. */
function istToday(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const weekday = ist.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${weekday} ${ist.toISOString().slice(0, 10)}`;
}

/**
 * Voice command → AI extraction (a plan of one or more operations) → deterministic resolution
 * → preview. Never writes: posting still requires the preview token and an explicit confirm.
 *
 * A single ordinary entry keeps the original single-transaction preview (`preview`). Several
 * operations, or a party that has to be added, use the plan preview (`plan`). A question alone
 * ("aaj kitna profit hua?") is answered from posted data (`answer`).
 */
export async function interpretVoiceCommand(
  db: Db,
  actor: ActorContext,
  deps: VoiceDeps,
  raw: unknown,
) {
  const request = parseInput(voiceInterpretRequestSchema, raw);
  const snapshot = await loadSnapshot(db, actor.businessId);

  let extracted = request.extraction;
  if (!extracted) {
    if (!deps.extractor) {
      throw new AppError(
        'AI_UNAVAILABLE',
        'AI extraction is not configured on the server (GEMINI_API_KEY)',
        { reason: 'AI_NOT_CONFIGURED' },
      );
    }
    extracted = await deps.extractor.extract(request.text, hintsFrom(snapshot));
  }
  const extraction = toAiPlan(extracted);

  if (extraction.operations.length > MAX_PLAN_STEPS) {
    return {
      text: request.text,
      intent: extraction.operations[0]?.intent ?? ('UNKNOWN' as const),
      extraction,
      question: extraction.question,
      operationCount: extraction.operations.length,
      aiNotes: extraction.unclear,
      status: 'UNSUPPORTED' as const,
      message: `This command has ${extraction.operations.length} steps; at most ${MAX_PLAN_STEPS} fit in one. Please say it in two parts.`,
      tooManySteps: { steps: extraction.operations.length, max: MAX_PLAN_STEPS },
      clarifications: [],
      warnings: [],
    };
  }

  const resolution = resolvePlan(extraction, snapshot, request.answers, {
    ...request.context,
    text: request.text,
  });
  const ops = resolution.operations;
  const transactions = ops.filter((o) => o.kind === 'TRANSACTION');
  const counts = ops.filter((o) => o.kind === 'STOCK_COUNT');
  const ignored = ops.filter(
    (o) => o.kind === 'UNSUPPORTED' || (o.kind === 'STOCK_COUNT' && transactions.length > 0),
  );
  const base = {
    text: request.text,
    intent: ops[0]?.intent ?? ('UNKNOWN' as const),
    extraction,
    question: extraction.question,
    operationCount: ops.length,
    aiNotes: [
      ...extraction.unclear,
      ...ignored.map((o) =>
        o.kind === 'STOCK_COUNT'
          ? `Step ${o.index + 1}: a stock count cannot be combined with entries; say it separately.`
          : `Step ${o.index + 1} was not understood and is left out.`,
      ),
    ],
  };

  if (transactions.length === 0 && counts.length === 0) {
    const answered = { ...base, status: 'ANSWER' as const, clarifications: [], warnings: [] };
    if (extraction.question === 'PROFIT') {
      return {
        ...answered,
        answer: {
          kind: 'PROFIT_TODAY' as const,
          report: await profitForPeriod(db, actor.businessId, {
            daysAgo: Number(extraction.about?.daysAgo ?? 0),
            period: extraction.about?.period ?? 'DAY',
          }),
        },
      };
    }
    if (extraction.question === 'BALANCE') {
      return {
        ...answered,
        answer: await answerBalance(
          db,
          actor.businessId,
          snapshot,
          extraction.about?.party ?? null,
        ),
      };
    }
    if (extraction.question === 'STOCK') {
      return {
        ...answered,
        answer: await answerStock(
          db,
          actor.businessId,
          snapshot,
          extraction.about?.item ?? null,
          extraction.about?.godown ?? null,
        ),
      };
    }
    return {
      ...base,
      status: 'UNSUPPORTED' as const,
      message:
        'This does not look like a purchase, sale, payment, transfer or stock count. Please rephrase.',
      clarifications: [],
      warnings: [],
    };
  }

  if (transactions.length === 0) {
    const clarifications = resolution.clarifications;
    if (clarifications.length > 0) {
      return { ...base, status: 'NEEDS_CLARIFICATION' as const, clarifications, warnings: [] };
    }
    return {
      ...base,
      status: 'STOCK_COUNT' as const,
      clarifications: [],
      warnings: [],
      stockCount: await compareCount(
        db,
        actor.businessId,
        snapshot,
        counts.flatMap((o) => (o.kind === 'STOCK_COUNT' ? o.lines : [])),
      ),
    };
  }

  const clarifications = resolution.clarifications.filter((c) =>
    transactions.some((t) => t.index === c.operationIndex),
  );
  const first = transactions[0]!;
  const transactionType = first.kind === 'TRANSACTION' ? first.type : undefined;
  if (clarifications.length > 0) {
    return {
      ...base,
      status: 'NEEDS_CLARIFICATION' as const,
      transactionType,
      clarifications,
      warnings: resolution.warnings,
    };
  }

  const drafts = transactions.map((t) => (t.kind === 'TRANSACTION' ? t.draft : {}));
  const single =
    drafts.length === 1 && resolution.newParties.length === 0 && extraction.question === 'NONE';

  if (single) {
    // One ordinary entry: the original preview (same plan as posting, signed confirm token).
    const preview = await previewTransaction(db, actor, drafts[0], deps.secret, TRANSACTION_TYPES);
    return {
      ...base,
      status: 'READY' as const,
      transactionType,
      clarifications: [],
      warnings: resolution.warnings,
      newSizes: sizesToSave(snapshot, resolution.newSizes),
      preview,
    };
  }

  const plan = await previewPlan(
    db,
    actor,
    { newParties: resolution.newParties, operations: drafts },
    deps.secret,
  );
  return {
    ...base,
    status: 'READY' as const,
    transactionType,
    clarifications: [],
    warnings: resolution.warnings,
    newSizes: sizesToSave(snapshot, resolution.newSizes),
    plan,
  };
}

/**
 * Package sizes this command used that the product does not have yet ("1 bori Chawal = 50 kg").
 * Offered to the owner after posting; product data never changes without their say.
 */
function sizesToSave(
  snapshot: CatalogSnapshot,
  sizes: { itemId: string; unitId: string; factor: string }[],
) {
  return sizes.flatMap((s) => {
    const item = snapshot.items.find((i) => i.id === s.itemId);
    const unit = snapshot.units.find((u) => u.id === s.unitId);
    const base = snapshot.units.find((u) => u.id === item?.baseUnitId);
    return item && unit && base
      ? [
          {
            item: { id: item.id, name: item.name, nameHi: item.nameHi },
            unit: { id: unit.id, code: unit.code },
            factor: s.factor,
            baseUnit: base.code,
          },
        ]
      : [];
  });
}

/** Physical count vs recorded stock. Read-only: adjustments come with the audit workflow. */
async function compareCount(
  db: Db,
  businessId: string,
  snapshot: CatalogSnapshot,
  lines: { itemId: string; godownId: string; unitId: string; quantity: string }[],
) {
  const balances = await db.stockBalance.findMany({
    where: { businessId, OR: lines.map((l) => ({ itemId: l.itemId, godownId: l.godownId })) },
  });
  return lines.map((l) => {
    const item = snapshot.items.find((i) => i.id === l.itemId)!;
    const factors = buildItemUnitFactors(item);
    const unit = snapshot.units.find((u) => u.id === l.unitId);
    const baseUnit = snapshot.units.find((u) => u.id === item.baseUnitId);
    const godown = snapshot.godowns.find((g) => g.id === l.godownId)!;
    const recorded = dec(
      balances.find((b) => b.itemId === l.itemId && b.godownId === l.godownId)?.quantity ?? ZERO,
    );
    const counted = toBaseQuantity(factors, l.quantity, l.unitId);
    const variance = counted.minus(recorded);
    return {
      item: { id: item.id, name: item.name, nameHi: item.nameHi },
      godown: { id: godown.id, code: godown.code, name: godown.name },
      unitId: l.unitId,
      unit: unit?.code ?? '',
      baseUnit: baseUnit?.code ?? '',
      counted: qty(dec(l.quantity)),
      countedBase: qty(counted),
      recordedBase: qty(recorded),
      recordedInUnit: qty(fromBaseQuantity(factors, recorded, l.unitId)),
      varianceBase: qty(variance),
      varianceInUnit: qty(fromBaseQuantity(factors, variance, l.unitId)),
      /** Bags shown whole ("68 bori + 10 kg"); null for weights such as kg or quintal. */
      packages: isPackageUnit(unit)
        ? {
            counted: wholePackages(counted, factorFor(factors, l.unitId), baseUnit?.code),
            recorded: wholePackages(recorded, factorFor(factors, l.unitId), baseUnit?.code),
            variance: wholePackages(variance, factorFor(factors, l.unitId), baseUnit?.code),
          }
        : null,
      status: variance.isZero()
        ? ('MATCH' as const)
        : variance.lt(0)
          ? ('SHORT' as const)
          : ('EXCESS' as const),
    };
  });
}
