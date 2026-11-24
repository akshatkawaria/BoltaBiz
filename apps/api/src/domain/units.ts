import { AppError } from '../lib/errors.js';
import { dec, roundQty, type Dec, type DecimalLike } from './decimal.js';

/** The conversions configured for one item: unitId → (1 unit = factor × base unit). */
export type ItemUnitFactors = {
  itemId: string;
  itemName: string;
  baseUnitId: string;
  factors: ReadonlyMap<string, Dec>;
};

export function buildItemUnitFactors(item: {
  id: string;
  name: string;
  baseUnitId: string;
  units: readonly { unitId: string; factor: DecimalLike }[];
}): ItemUnitFactors {
  return {
    itemId: item.id,
    itemName: item.name,
    baseUnitId: item.baseUnitId,
    factors: new Map(item.units.map((u) => [u.unitId, dec(u.factor)])),
  };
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
