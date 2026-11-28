import { AppError } from '../lib/errors.js';
import { dec, roundQty, type Dec, type DecimalLike } from './decimal.js';

/** The conversions configured for one item: unitId → (1 unit = factor × base unit). */
export type ItemUnitFactors = {
  itemId: string;
  itemName: string;
  baseUnitId: string;
  factors: ReadonlyMap<string, Dec>;
};

/** One packaging configuration of a product: 1 unit = factor × base unit. */
export type PackagingRow = {
  unitId: string;
  factor: DecimalLike;
  isDefault?: boolean;
  isActive?: boolean;
};

/** Active sizes of a unit for a product, default first (a product may have 30 and 50 kg bori). */
export function activeSizes(units: readonly PackagingRow[], unitId: string): PackagingRow[] {
  return units
    .filter((u) => u.unitId === unitId && u.isActive !== false)
    .sort((a, b) => Number(b.isDefault !== false) - Number(a.isDefault !== false));
}

/**
 * The factors used when a line does not name its own size: per unit, the default active size
 * (or the only one). Inactive sizes are kept for history but never applied.
 */
export function buildItemUnitFactors(item: {
  id: string;
  name: string;
  baseUnitId: string;
  units: readonly PackagingRow[];
}): ItemUnitFactors {
  const factors = new Map<string, Dec>();
  for (const unitId of new Set(item.units.map((u) => u.unitId))) {
    const preferred = activeSizes(item.units, unitId)[0];
    if (preferred) factors.set(unitId, dec(preferred.factor));
  }
  return { itemId: item.id, itemName: item.name, baseUnitId: item.baseUnitId, factors };
}

/** Factor for `unitId` on this item. Throws if the unit isn't configured for the item. */
export function factorFor(item: ItemUnitFactors, unitId: string): Dec {
  const factor = item.factors.get(unitId);
  if (!factor || factor.lte(0)) {
    throw new AppError('VALIDATION_ERROR', `Unit is not configured for item "${item.itemName}"`, {
      itemId: item.itemId,
      unitId,
    });
  }
  return factor;
}

/** Quantity in `unitId` → quantity in the item's base unit, rounded to 3 dp. */
export function toBaseQuantity(item: ItemUnitFactors, quantity: DecimalLike, unitId: string): Dec {
  return roundQty(dec(quantity).times(factorFor(item, unitId)));
}

/** Base-unit quantity → quantity in `unitId`, rounded to 3 dp (for display). */
export function fromBaseQuantity(
  item: ItemUnitFactors,
  quantityBase: DecimalLike,
  unitId: string,
): Dec {
  return roundQty(dec(quantityBase).div(factorFor(item, unitId)));
}

/** Converts between two units of the same item, e.g. bori → quintal. */
export function convertQuantity(
  item: ItemUnitFactors,
  quantity: DecimalLike,
  fromUnitId: string,
  toUnitId: string,
): Dec {
  return roundQty(dec(quantity).times(factorFor(item, fromUnitId)).div(factorFor(item, toUnitId)));
}

/**
 * A base quantity as whole packages plus the rest in the base unit: 690 kg of 40 kg bori is
 * 17 bori + 10 kg, never "17.25 bori". Exact (nothing is rounded away); negative quantities
 * split the same way (−17 bori − 10 kg). Display only: stock stays in the base unit.
 */
export function wholePackages(
  quantityBase: DecimalLike,
  size: DecimalLike,
  /** The base unit's code, carried for display ("+ 10 kg"). */
  restUnit?: string,
): { whole: string; rest: string; restUnit?: string } {
  const base = dec(quantityBase);
  const per = dec(size);
  if (per.lte(0)) throw new AppError('VALIDATION_ERROR', 'Package size must be positive');
  const whole = base.div(per).trunc();
  const rest = base.minus(whole.times(per));
  return {
    whole: whole.isZero() ? '0' : whole.toFixed(0),
    rest: rest.isZero() ? '0' : rest.toString(),
    ...(restUnit !== undefined && { restUnit }),
  };
}

/** Packages (bori, katta, packet) are counted whole; weights (kg, quintal) may be fractional. */
export const isPackageUnit = (unit: { kind?: string | null } | null | undefined) =>
  unit?.kind === 'COUNT';
