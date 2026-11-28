import { dec, ZERO } from '../../domain/decimal.js';
import {
  matchByName,
  matchGodown,
  matchPartyName,
  nounBaseForm,
  type Candidate,
} from '../../domain/matching.js';
import {
  buildItemUnitFactors,
  fromBaseQuantity,
  isPackageUnit,
  wholePackages,
} from '../../domain/units.js';
import type { Db } from '../../lib/prisma.js';
import { balanceDirection, money, qty } from '../catalog/catalog.dto.js';
import type { CatalogSnapshot } from '../voice/resolve.js';

/**
 * Answers to spoken questions, read from stored records only (never from the AI):
 *   BALANCE — "Sharma ka kitna udhaar hai?" (one party) or "kiska kitna baaki hai?" (everyone)
 *   STOCK   — "G1 mein kitna chana hai?" (any product and/or godown)
 */

/** As spoken, else its dictionary form ("चने" → "चना", "chane" → "chana"). */
const matchItem = (mention: string, candidates: Candidate[]) => {
  const direct = matchByName(mention, candidates);
  return direct.kind === 'none' ? matchByName(nounBaseForm(mention), candidates) : direct;
};

export async function answerBalance(
  db: Db,
  businessId: string,
  snapshot: CatalogSnapshot,
  partyMention: string | null,
) {
  const parties = await db.party.findMany({
    where: { businessId },
    select: { id: true, name: true, type: true, balance: true },
  });
  const row = (p: (typeof parties)[number]) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    balance: money(dec(p.balance).abs()),
    direction: balanceDirection(p.balance),
  });

  if (partyMention) {
    const m = matchPartyName(
      partyMention,
      snapshot.parties.map((p) => ({ id: p.id, names: [p.name, ...p.aliases] })),
    );
    const ids =
      m.kind === 'unique'
        ? [m.id]
        : m.kind === 'ambiguous'
          ? m.ids
          : (m.suggestions ?? []).slice(0, 3);
    return {
      kind: 'BALANCE' as const,
      party: partyMention,
      match: m.kind,
      rows: parties.filter((p) => ids.includes(p.id)).map(row),
    };
  }

  const open = parties.filter((p) => !dec(p.balance).isZero());
  const receivable = open
    .filter((p) => dec(p.balance).gt(0))
    .reduce((s, p) => s.plus(dec(p.balance)), ZERO);
  const payable = open
    .filter((p) => dec(p.balance).lt(0))
    .reduce((s, p) => s.plus(dec(p.balance).abs()), ZERO);
  return {
    kind: 'BALANCE' as const,
    party: null,
    match: 'all' as const,
    totalReceivable: money(receivable),
    totalPayable: money(payable),
    rows: open
      .sort((a, b) => dec(b.balance).abs().comparedTo(dec(a.balance).abs()))
      .slice(0, 12)
      .map(row),
  };
}

export async function answerStock(
  db: Db,
  businessId: string,
  snapshot: CatalogSnapshot,
  itemMention: string | null,
  godownMention: string | null,
) {
  const items = snapshot.items.filter((i) => i.isActive);
  const godowns = snapshot.godowns.filter((g) => g.isActive);
  const candidates = items.map((i) => ({ id: i.id, names: [i.name, i.nameHi, ...i.aliases] }));
  const itemMatch = itemMention ? matchItem(itemMention, candidates) : null;
  const itemIds =
    itemMatch?.kind === 'unique'
      ? [itemMatch.id]
      : itemMatch?.kind === 'ambiguous'
        ? itemMatch.ids
        : null;
  const godownMatch = godownMention ? matchGodown(godownMention, godowns) : null;
  const godownId = godownMatch?.kind === 'unique' ? godownMatch.id : null;

  const notFound = {
    item: Boolean(itemMention) && !itemIds,
    godown: Boolean(godownMention) && !godownId,
  };
  const balances = await db.stockBalance.findMany({
    where: {
      businessId,
      ...(itemIds && { itemId: { in: itemIds } }),
      ...(godownId && { godownId }),
    },
  });
  const rows = balances
    .map((b) => {
      const item = items.find((i) => i.id === b.itemId);
      const godown = godowns.find((g) => g.id === b.godownId);
      if (!item || !godown) return null;
      const factors = buildItemUnitFactors(item);
      // The trader's own unit: the first bag-type unit (not kg, not quintal).
      const bagUnit = item.units.find(
        (u) =>
          u.unitId !== item.baseUnitId &&
          u.isActive !== false &&
          snapshot.units.find((x) => x.id === u.unitId)?.code !== 'quintal',
      );
      const unit = (id: string) => snapshot.units.find((x) => x.id === id)?.code ?? '';
      return {
        godown: { id: godown.id, code: godown.code, name: godown.name },
        item: { id: item.id, name: item.name, nameHi: item.nameHi },
        quantityBase: qty(b.quantity),
        baseUnit: unit(item.baseUnitId),
        inUnit: bagUnit ? qty(fromBaseQuantity(factors, b.quantity, bagUnit.unitId)) : null,
        /** "17 bori + 10 kg": bags are never shown as a fraction. */
        packages:
          bagUnit && isPackageUnit(snapshot.units.find((x) => x.id === bagUnit.unitId))
            ? wholePackages(b.quantity, factors.factors.get(bagUnit.unitId)!, unit(item.baseUnitId))
            : null,
        unit: bagUnit ? unit(bagUnit.unitId) : null,
      };
    })
    .filter((r) => r !== null)
    .sort(
      (a, b) =>
        a.item.name.localeCompare(b.item.name) || a.godown.code.localeCompare(b.godown.code),
    );
  return { kind: 'STOCK' as const, item: itemMention, godown: godownMention, notFound, rows };
}
