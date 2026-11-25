import { TRANSACTION_TYPES, voiceInterpretRequestSchema } from '@boltabiz/shared';
import { dec, ZERO } from '../../domain/decimal.js';
import { buildItemUnitFactors, fromBaseQuantity, toBaseQuantity } from '../../domain/units.js';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { qty } from '../catalog/catalog.dto.js';
import { previewTransaction } from '../transactions/transactions.workflow.js';
import type { TransactionExtractor } from './extractor.js';
import type { ExtractionHints } from './prompt.js';
import { resolveExtraction, type CatalogSnapshot } from './resolve.js';

export type VoiceDeps = { extractor: TransactionExtractor | null; secret: string };

async function loadSnapshot(db: Db, businessId: string): Promise<CatalogSnapshot> {
  const [units, items, godowns, parties] = await Promise.all([
    db.unit.findMany({
      where: { businessId },
      select: { id: true, code: true, name: true, nameHi: true, aliases: true },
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
        units: { select: { unitId: true, factor: true } },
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
      units: i.units.map((u) => ({ unitId: u.unitId, factor: u.factor.toString() })),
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
  };
}

/**
 * Voice command → AI extraction → deterministic resolution → existing preview.
 * Never writes: posting still requires the preview token and an explicit confirm.
 */
export async function interpretVoiceCommand(
  db: Db,
  actor: ActorContext,
  deps: VoiceDeps,
  raw: unknown,
) {
  const request = parseInput(voiceInterpretRequestSchema, raw);
  const snapshot = await loadSnapshot(db, actor.businessId);

  let extraction = request.extraction;
  if (!extraction) {
    if (!deps.extractor) {
      throw new AppError(
        'AI_UNAVAILABLE',
        'AI extraction is not configured on the server (GEMINI_API_KEY)',
      );
    }
    extraction = await deps.extractor.extract(request.text, hintsFrom(snapshot));
  }

  const resolution = resolveExtraction(extraction, snapshot, request.answers, request.context);
  const base = {
    text: request.text,
    intent: extraction.intent,
    extraction,
    aiNotes: extraction.unclear,
  };

  if (resolution.kind === 'UNSUPPORTED') {
    return {
      ...base,
      status: 'UNSUPPORTED' as const,
      message: resolution.message,
      clarifications: [],
      warnings: [],
    };
  }

  if (resolution.kind === 'STOCK_COUNT') {
    if (resolution.clarifications.length > 0) {
      return {
        ...base,
        status: 'NEEDS_CLARIFICATION' as const,
        clarifications: resolution.clarifications,
        warnings: [],
      };
    }
    return {
      ...base,
      status: 'STOCK_COUNT' as const,
      clarifications: [],
      warnings: [],
      stockCount: await compareCount(db, actor.businessId, snapshot, resolution.lines),
    };
  }

  if (resolution.clarifications.length > 0) {
    return {
      ...base,
      status: 'NEEDS_CLARIFICATION' as const,
      transactionType: resolution.type,
      clarifications: resolution.clarifications,
      warnings: resolution.warnings,
    };
  }

  // Complete: hand over to the existing preview (same plan as posting, signed confirm token).
  const preview = await previewTransaction(
    db,
    actor,
    resolution.draft,
    deps.secret,
    TRANSACTION_TYPES,
  );
  return {
    ...base,
    status: 'READY' as const,
    transactionType: resolution.type,
    clarifications: [],
    warnings: resolution.warnings,
    preview,
  };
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
      status: variance.isZero()
        ? ('MATCH' as const)
        : variance.lt(0)
          ? ('SHORT' as const)
          : ('EXCESS' as const),
    };
  });
}
