import { dec, type DecimalLike } from '../../domain/decimal.js';
import type { Godown, Item, ItemUnit, Party, Unit } from '../../generated/prisma/client.js';

// API responses carry decimals as fixed-scale strings: quantities 3 dp, money 2 dp.
export const qty = (value: DecimalLike): string => dec(value).toFixed(3);
export const money = (value: DecimalLike): string => dec(value).toFixed(2);

export const unitDto = (u: Unit) => ({
  id: u.id,
  code: u.code,
  name: u.name,
  nameHi: u.nameHi,
  kind: u.kind,
  aliases: u.aliases,
});

export const godownDto = (g: Godown) => ({
  id: g.id,
  code: g.code,
  name: g.name,
  nameHi: g.nameHi,
  isActive: g.isActive,
});

type ItemWithUnits = Item & { units: (ItemUnit & { unit: Unit })[] };

const sizeDto = (item: ItemWithUnits, u: ItemWithUnits['units'][number]) => ({
  id: u.id,
  unitId: u.unitId,
  code: u.unit.code,
  name: u.unit.name,
  nameHi: u.unit.nameHi,
  factor: dec(u.factor).toString(),
  isBase: u.unitId === item.baseUnitId,
  isDefault: u.isDefault,
});
const byBaseThenSize = (a: { isBase: boolean; factor: string }, b: typeof a) =>
  Number(b.isBase) - Number(a.isBase) || dec(a.factor).cmp(dec(b.factor));

export const itemDto = (item: ItemWithUnits) => {
  const active = item.units.filter((u) => u.isActive);
  return {
    id: item.id,
    name: item.name,
    nameHi: item.nameHi,
    category: item.category,
    aliases: item.aliases,
    isActive: item.isActive,
    baseUnitId: item.baseUnitId,
    /**
     * One entry per unit, with the size used when none is named (the default): 1 <unit> =
     * factor × base unit, for THIS product.
     */
    units: [...new Set(active.map((u) => u.unitId))]
      .map((unitId) => {
        const of = active.filter((u) => u.unitId === unitId);
        return sizeDto(item, of.find((u) => u.isDefault) ?? of[0]!);
      })
      .sort(byBaseThenSize),
    /** Every active package size; a unit may have several (30 and 50 kg bori). */
    sizes: active.map((u) => sizeDto(item, u)).sort(byBaseThenSize),
  };
};

export function balanceDirection(balance: DecimalLike) {
  const b = dec(balance);
  return b.gt(0) ? 'RECEIVABLE' : b.lt(0) ? 'PAYABLE' : 'SETTLED';
}

export const partyDto = (p: Party) => ({
  id: p.id,
  name: p.name,
  type: p.type,
  phone: p.phone,
  aliases: p.aliases,
  /** + the party owes us (udhaar); − we owe the party. */
  balance: money(p.balance),
  balanceDirection: balanceDirection(p.balance),
});
