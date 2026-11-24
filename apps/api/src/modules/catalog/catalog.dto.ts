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

export const itemDto = (item: ItemWithUnits) => ({
  id: item.id,
  name: item.name,
  nameHi: item.nameHi,
  category: item.category,
  aliases: item.aliases,
  isActive: item.isActive,
  baseUnitId: item.baseUnitId,
  /** 1 <unit> = factor × base unit, for THIS product. */
  units: item.units
    .map((u) => ({
      unitId: u.unitId,
      code: u.unit.code,
      name: u.unit.name,
      nameHi: u.unit.nameHi,
      factor: dec(u.factor).toString(),
      isBase: u.unitId === item.baseUnitId,
    }))
    .sort((a, b) => Number(b.isBase) - Number(a.isBase) || dec(a.factor).cmp(dec(b.factor))),
});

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
