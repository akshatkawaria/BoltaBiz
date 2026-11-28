import { dec, roundQty, ZERO, type Dec, type DecimalLike } from './decimal.js';
import {
  factorFor,
  fromBaseQuantity,
  toBaseQuantity,
  wholePackages,
  type ItemUnitFactors,
} from './units.js';

/**
 * Pure stock-audit arithmetic. Variances are always in the item's base unit and converted for
 * display with the item's own conversions, so "2 bori short" means 80 kg for chana (40 kg bags)
 * and 100 kg for cheeni (50 kg bags).
 */

export type CountStatus = 'MATCH' | 'SHORT' | 'EXCESS';

export function countStatus(varianceBase: Dec): CountStatus {
  return varianceBase.isZero() ? 'MATCH' : varianceBase.lt(0) ? 'SHORT' : 'EXCESS';
}

/** A physical count compared with the recorded quantity at the time of counting. */
export function evaluateCount(
  item: ItemUnitFactors,
  countedQuantity: DecimalLike,
  countedUnitId: string,
  expectedBase: DecimalLike,
) {
  const countedBase = toBaseQuantity(item, countedQuantity, countedUnitId);
  const expected = roundQty(dec(expectedBase));
  const varianceBase = countedBase.minus(expected);
  return { countedBase, expectedBase: expected, varianceBase, status: countStatus(varianceBase) };
}

/**
 * A base quantity expressed in every unit configured for the item, smallest unit first.
 * Packages (`packageUnitIds`: bori, katta) also come as whole bags plus the rest in the base
 * unit, since a bag is never shown as a fraction.
 */
export function inAllUnits(
  item: ItemUnitFactors,
  quantityBase: DecimalLike,
  unitCodes: ReadonlyMap<string, string>,
  packageUnitIds: ReadonlySet<string> = new Set(),
): {
  unitId: string;
  unit: string;
  quantity: string;
  packages: { whole: string; rest: string; restUnit?: string } | null;
}[] {
  return [...item.factors.entries()]
    .sort(([, a], [, b]) => a.cmp(b))
    .map(([unitId, size]) => ({
      unitId,
      unit: unitCodes.get(unitId) ?? unitId,
      quantity: fromBaseQuantity(item, quantityBase, unitId).toFixed(3),
      packages: packageUnitIds.has(unitId)
        ? wholePackages(quantityBase, size, unitCodes.get(item.baseUnitId))
        : null,
    }));
}

/** Validates that a count's unit is configured for the product (throws otherwise). */
export function assertCountUnit(item: ItemUnitFactors, unitId: string): void {
  factorFor(item, unitId);
}

/** Items whose difference needs an explanation before an owner can approve. */
export function missingReasons(
  lines: readonly { itemId: string; varianceBase: DecimalLike }[],
  reasons: ReadonlyMap<string, string>,
): string[] {
  return lines
    .filter((l) => !dec(l.varianceBase).isZero())
    .filter((l) => !(reasons.get(l.itemId)?.trim().length ?? 0))
    .map((l) => l.itemId);
}

export const sumVariance = (lines: readonly { varianceBase: DecimalLike }[]): Dec =>
  lines.reduce((acc, l) => acc.plus(dec(l.varianceBase)), ZERO);
