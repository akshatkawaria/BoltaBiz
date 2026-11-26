import { roundMoney, sum, type Dec } from './decimal.js';

/**
 * Gross profit, computed from recorded amounts only (never estimated by the AI).
 *
 * Costing basis — LATEST PURCHASE COST: goods sold are costed at the cost per base unit (₹/kg)
 * of that product's most recent purchase made before the sale, i.e. purchase amount ÷ purchased
 * kg (a purchase split over several lines or godowns is averaged). BoltaBiz had no costing
 * method before this; opening stock carries no price, so sales that only opening stock could
 * have supplied have no cost and are reported as missing instead of guessed.
 *
 *   revenue            = Σ sale line amounts
 *   cost of goods sold = Σ sold kg × cost per kg
 *   gross profit       = revenue − cost of goods sold   (only when every sold line has a cost)
 *
 * Gross profit is not cash: what was received, and what is still udhaar, are reported apart.
 */

export type PurchaseCost = {
  /** Where the cost came from, for display: a voucher number or a step of the command. */
  source: string;
  /** ₹ per base unit, unrounded (e.g. 355 ÷ 100 kg = 3.55). */
  costPerBase: Dec;
};

/** Cost per base unit of one purchase for one product: amount ÷ quantity over its lines. */
export function purchaseCost(
  lines: readonly { quantityBase: Dec; amount: Dec }[],
  source: string,
): PurchaseCost | null {
  const quantity = sum(lines.map((l) => l.quantityBase));
  if (quantity.lte(0)) return null;
  return { source, costPerBase: sum(lines.map((l) => l.amount)).div(quantity) };
}

export type SoldLine = {
  itemId: string;
  quantityBase: Dec;
  amount: Dec;
  cost: PurchaseCost | null;
};

export type CostedLine = SoldLine & { costOfGoods: Dec | null; profit: Dec | null };

export type GrossProfit = {
  revenue: Dec;
  /** Cost of the sold lines whose cost is known. */
  costOfGoodsSold: Dec;
  /** Null unless every sold line has a cost. */
  grossProfit: Dec | null;
  /** Profit on the lines that do have a cost (equals grossProfit when complete). */
  profitOnCostedSales: Dec;
  complete: boolean;
  lines: CostedLine[];
  /** Products sold without any earlier purchase price. */
  missingCostItemIds: string[];
};

export function grossProfit(lines: readonly SoldLine[]): GrossProfit {
  const costed: CostedLine[] = lines.map((l) => {
    const costOfGoods = l.cost ? roundMoney(l.quantityBase.times(l.cost.costPerBase)) : null;
    return { ...l, costOfGoods, profit: costOfGoods ? l.amount.minus(costOfGoods) : null };
  });
  const revenue = sum(costed.map((l) => l.amount));
  const known = costed.filter((l) => l.costOfGoods !== null);
  const costOfGoodsSold = sum(known.map((l) => l.costOfGoods!));
  const profitOnCostedSales = sum(known.map((l) => l.profit!));
  const complete = known.length === costed.length;
  return {
    revenue,
    costOfGoodsSold,
    grossProfit: complete ? revenue.minus(costOfGoodsSold) : null,
    profitOnCostedSales,
    complete,
    lines: costed,
    missingCostItemIds: [
      ...new Set(costed.filter((l) => l.costOfGoods === null).map((l) => l.itemId)),
    ],
  };
}

export const NO_PROFIT: GrossProfit = grossProfit([]);
