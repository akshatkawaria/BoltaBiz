import type { ParsedTransactionInput, PaymentModeInput } from '@boltabiz/shared';
import type {
  LedgerEntryType,
  MovementType,
  PartyType,
  PaymentMode,
  TransactionType,
} from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import { dec, roundMoney, sum, ZERO, type Dec } from './decimal.js';
import { factorFor, toBaseQuantity, type ItemUnitFactors } from './units.js';

// Compile-time guard: the shared payment modes must match the database enum.
const _paymentModes: Record<PaymentModeInput, PaymentMode> = {
  CASH: 'CASH',
  UPI: 'UPI',
  BANK: 'BANK',
};
void _paymentModes;

/** Reference data the plan needs, already loaded and scoped to one business. */
export type PostingCatalog = {
  items: ReadonlyMap<string, ItemUnitFactors & { isActive: boolean }>;
  godownIds: ReadonlySet<string>;
  parties: ReadonlyMap<string, { id: string; name: string; type: PartyType }>;
};

export type PlannedLine = {
  lineNo: number;
  itemId: string;
  godownId: string;
  toGodownId: string | null;
  unitId: string;
  quantity: Dec;
  quantityBase: Dec;
  /** Base units in one `unitId` as used on this line (the bag size), recorded with the line. */
  unitFactor?: Dec;
  rate: Dec | null;
  rateUnitId: string | null;
  amount: Dec;
};

export type PlannedMovement = {
  lineNo: number;
  itemId: string;
  godownId: string;
  type: MovementType;
  quantityBase: Dec;
};

export type PlannedLedgerEntry = { type: LedgerEntryType; amount: Dec };

export type StockDelta = { godownId: string; itemId: string; delta: Dec };

export type PostingPlan = {
  type: TransactionType;
  partyId: string | null;
  totalAmount: Dec;
  paidAmount: Dec;
  paymentMode: PaymentMode | null;
  lines: PlannedLine[];
  movements: PlannedMovement[];
  ledgerEntries: PlannedLedgerEntry[];
  /** Net stock change per (godown, item), sorted for a consistent lock order. */
  stockDeltas: StockDelta[];
  /** Net change to the party's balance (+ = party owes us more). */
  partyBalanceDelta: Dec;
};

function fail(message: string, details?: unknown): never {
  throw new AppError('VALIDATION_ERROR', message, details);
}

function requireItem(catalog: PostingCatalog, itemId: string) {
  const item = catalog.items.get(itemId);
  if (!item) fail('Unknown item', { itemId });
  if (!item.isActive) fail(`Item "${item.itemName}" is inactive`, { itemId });
  return item;
}

function requireGodown(catalog: PostingCatalog, godownId: string): void {
  if (!catalog.godownIds.has(godownId)) fail('Unknown godown', { godownId });
}

function requireParty(catalog: PostingCatalog, partyId: string, allowed?: readonly PartyType[]) {
  const party = catalog.parties.get(partyId);
  if (!party) fail('Unknown party', { partyId });
  if (allowed && !allowed.includes(party.type)) {
    fail(`"${party.name}" is not set up as a ${allowed[0]?.toLowerCase()}`, { partyId });
  }
  return party;
}

/**
 * Line amount = quantity × rate, where the rate may be quoted in a different unit.
 * Example: 10 bori of chana (40 kg/bori) at ₹52/kg = 10 × 40 / 1 × 52 = ₹20,800.
 * Computed at full precision and rounded once, to paise.
 */
export function lineAmount(
  item: ItemUnitFactors,
  quantity: Dec,
  unitId: string,
  rate: Dec,
  rateUnitId: string,
): Dec {
  if (rateUnitId === unitId) return roundMoney(quantity.times(rate));
  const quantityInRateUnit = quantity
    .times(factorFor(item, unitId))
    .div(factorFor(item, rateUnitId));
  return roundMoney(quantityInRateUnit.times(rate));
}

/** Aggregates movements into one net delta per (godown, item), dropping zero nets. */
export function aggregateStockDeltas(movements: readonly PlannedMovement[]): StockDelta[] {
  const byKey = new Map<string, StockDelta>();
  for (const movement of movements) {
    const key = `${movement.godownId}\u0000${movement.itemId}`;
    const existing = byKey.get(key);
    if (existing) existing.delta = existing.delta.plus(movement.quantityBase);
    else
      byKey.set(key, {
        godownId: movement.godownId,
        itemId: movement.itemId,
        delta: movement.quantityBase,
      });
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, delta]) => delta)
    .filter((delta) => !delta.delta.isZero());
}

type TradeLineInput = Extract<ParsedTransactionInput, { type: 'SALE' }>['lines'][number];

/**
 * The item's conversions with this line's own bag size, if one was stated: 5 bori of 20 kg
 * are 100 kg even when a bori of this product is usually 40 kg. The base unit cannot be resized.
 */
export function lineFactors(
  item: ItemUnitFactors,
  unitId: string,
  unitSize: string | undefined,
): ItemUnitFactors {
  if (unitSize === undefined) return item;
  const size = dec(unitSize);
  if (unitId === item.baseUnitId) {
    if (!size.eq(1)) fail(`The base unit of "${item.itemName}" cannot have another size`);
    return item;
  }
  return { ...item, factors: new Map([...item.factors, [unitId, size]]) };
}

function planTradeLines(catalog: PostingCatalog, lines: readonly TradeLineInput[]): PlannedLine[] {
  return lines.map((line, index) => {
    const item = lineFactors(requireItem(catalog, line.itemId), line.unitId, line.unitSize);
    requireGodown(catalog, line.godownId);
    const quantity = dec(line.quantity);
    const rate = dec(line.rate);
    const rateUnitId = line.rateUnitId ?? line.unitId;
    return {
      lineNo: index + 1,
      itemId: item.itemId,
      godownId: line.godownId,
      toGodownId: null,
      unitId: line.unitId,
      quantity,
      quantityBase: toBaseQuantity(item, quantity, line.unitId),
      unitFactor: factorFor(item, line.unitId),
      rate,
      rateUnitId,
      amount: lineAmount(item, quantity, line.unitId, rate, rateUnitId),
    };
  });
}

function settle(
  total: Dec,
  payment: { amount: string; mode: PaymentModeInput } | undefined,
  partyId: string | null,
): { paid: Dec; mode: PaymentMode | null } {
  const paid = payment ? dec(payment.amount) : ZERO;
  if (paid.gt(total)) {
    fail('Paid amount cannot exceed the bill total', {
      total: total.toFixed(2),
      paid: paid.toFixed(2),
    });
  }
  if (paid.lt(total) && !partyId) {
    fail('A party is required when part of the bill is on credit (udhaar)');
  }
  return { paid, mode: payment ? payment.mode : null };
}

/**
 * Turns a validated transaction input into the exact rows to write.
 * Pure and deterministic: no I/O, no clock, no AI. The same plan is used for previews
 * (Phase 2) and for posting.
 */
export function buildPostingPlan(
  input: ParsedTransactionInput,
  catalog: PostingCatalog,
): PostingPlan {
  switch (input.type) {
    case 'SALE':
    case 'PURCHASE': {
      const isSale = input.type === 'SALE';
      const partyId = input.partyId
        ? requireParty(catalog, input.partyId, isSale ? ['CUSTOMER', 'BOTH'] : ['SUPPLIER', 'BOTH'])
            .id
        : null;
      const lines = planTradeLines(catalog, input.lines);
      const total = sum(lines.map((l) => l.amount));
      const { paid, mode } = settle(total, input.payment, partyId);

      const movements: PlannedMovement[] = lines.map((l) => ({
        lineNo: l.lineNo,
        itemId: l.itemId,
        godownId: l.godownId,
        type: isSale ? 'SALE_OUT' : 'PURCHASE_IN',
        quantityBase: isSale ? l.quantityBase.negated() : l.quantityBase,
      }));

      // Sale: customer owes the bill, then owes less by what they paid.
      // Purchase: we owe the supplier the bill, then owe less by what we paid.
      const ledgerEntries: PlannedLedgerEntry[] = [];
      if (partyId) {
        ledgerEntries.push(
          isSale ? { type: 'SALE', amount: total } : { type: 'PURCHASE', amount: total.negated() },
        );
        if (paid.gt(0)) {
          ledgerEntries.push(
            isSale
              ? { type: 'PAYMENT_IN', amount: paid.negated() }
              : { type: 'PAYMENT_OUT', amount: paid },
          );
        }
      }

      return {
        type: input.type,
        partyId,
        totalAmount: total,
        paidAmount: paid,
        paymentMode: mode,
        lines,
        movements,
        ledgerEntries,
        stockDeltas: aggregateStockDeltas(movements),
        partyBalanceDelta: sum(ledgerEntries.map((e) => e.amount)),
      };
    }

    case 'PAYMENT_IN':
    case 'PAYMENT_OUT': {
      const partyId = requireParty(catalog, input.partyId).id;
      const amount = dec(input.amount);
      const entry: PlannedLedgerEntry =
        input.type === 'PAYMENT_IN'
          ? { type: 'PAYMENT_IN', amount: amount.negated() }
          : { type: 'PAYMENT_OUT', amount };
      return {
        type: input.type,
        partyId,
        totalAmount: amount,
        paidAmount: amount,
        paymentMode: input.mode,
        lines: [],
        movements: [],
        ledgerEntries: [entry],
        stockDeltas: [],
        partyBalanceDelta: entry.amount,
      };
    }

    case 'STOCK_TRANSFER': {
      const lines: PlannedLine[] = input.lines.map((line, index) => {
        const item = lineFactors(requireItem(catalog, line.itemId), line.unitId, line.unitSize);
        requireGodown(catalog, line.fromGodownId);
        requireGodown(catalog, line.toGodownId);
        const quantity = dec(line.quantity);
        return {
          lineNo: index + 1,
          itemId: item.itemId,
          godownId: line.fromGodownId,
          toGodownId: line.toGodownId,
          unitId: line.unitId,
          quantity,
          quantityBase: toBaseQuantity(item, quantity, line.unitId),
          unitFactor: factorFor(item, line.unitId),
          rate: null,
          rateUnitId: null,
          amount: ZERO,
        };
      });
      const movements = lines.flatMap((l): PlannedMovement[] => [
        {
          lineNo: l.lineNo,
          itemId: l.itemId,
          godownId: l.godownId,
          type: 'TRANSFER_OUT',
          quantityBase: l.quantityBase.negated(),
        },
        {
          lineNo: l.lineNo,
          itemId: l.itemId,
          godownId: l.toGodownId!,
          type: 'TRANSFER_IN',
          quantityBase: l.quantityBase,
        },
      ]);
      return {
        type: 'STOCK_TRANSFER',
        partyId: null,
        totalAmount: ZERO,
        paidAmount: ZERO,
        paymentMode: null,
        lines,
        movements,
        ledgerEntries: [],
        stockDeltas: aggregateStockDeltas(movements),
        partyBalanceDelta: ZERO,
      };
    }

    case 'OPENING_STOCK': {
      const lines: PlannedLine[] = input.lines.map((line, index) => {
        const item = requireItem(catalog, line.itemId);
        requireGodown(catalog, line.godownId);
        const quantity = dec(line.quantity);
        return {
          lineNo: index + 1,
          itemId: item.itemId,
          godownId: line.godownId,
          toGodownId: null,
          unitId: line.unitId,
          quantity,
          quantityBase: toBaseQuantity(item, quantity, line.unitId),
          unitFactor: factorFor(item, line.unitId),
          rate: null,
          rateUnitId: null,
          amount: ZERO,
        };
      });
      const movements = lines.map((l): PlannedMovement => ({
        lineNo: l.lineNo,
        itemId: l.itemId,
        godownId: l.godownId,
        type: 'OPENING',
        quantityBase: l.quantityBase,
      }));
      return {
        type: 'OPENING_STOCK',
        partyId: null,
        totalAmount: ZERO,
        paidAmount: ZERO,
        paymentMode: null,
        lines,
        movements,
        ledgerEntries: [],
        stockDeltas: aggregateStockDeltas(movements),
        partyBalanceDelta: ZERO,
      };
    }

    case 'OPENING_BALANCE': {
      const partyId = requireParty(catalog, input.partyId).id;
      const amount = dec(input.amount);
      const signed = input.direction === 'RECEIVABLE' ? amount : amount.negated();
      return {
        type: 'OPENING_BALANCE',
        partyId,
        totalAmount: amount,
        paidAmount: ZERO,
        paymentMode: null,
        lines: [],
        movements: [],
        ledgerEntries: [{ type: 'OPENING_BALANCE', amount: signed }],
        stockDeltas: [],
        partyBalanceDelta: signed,
      };
    }
  }
}

/** Running balance after each ledger entry, starting from the party's balance before posting. */
export function runningBalances(before: Dec, entries: readonly PlannedLedgerEntry[]): Dec[] {
  let balance = before;
  return entries.map((entry) => (balance = balance.plus(entry.amount)));
}

export type StockShortfall = {
  godownId: string;
  itemId: string;
  available: Dec;
  required: Dec;
};

/**
 * Applies deltas to current balances and reports any (godown, item) that would go below zero.
 * Used for previews; posting enforces the same rule atomically in SQL.
 */
export function projectStock(
  current: ReadonlyMap<string, Dec>,
  deltas: readonly StockDelta[],
): { after: Map<string, Dec>; shortfalls: StockShortfall[] } {
  const after = new Map<string, Dec>();
  const shortfalls: StockShortfall[] = [];
  for (const { godownId, itemId, delta } of deltas) {
    const key = stockKey(godownId, itemId);
    const available = current.get(key) ?? ZERO;
    const next = available.plus(delta);
    after.set(key, next);
    if (next.lt(0)) shortfalls.push({ godownId, itemId, available, required: delta.negated() });
  }
  return { after, shortfalls };
}

export const stockKey = (godownId: string, itemId: string): string => `${godownId}:${itemId}`;
