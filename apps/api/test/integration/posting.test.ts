import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { dec } from '../../src/domain/decimal.js';
import { resetAllData } from '../../src/lib/dbReset.js';
import { AppError } from '../../src/lib/errors.js';
import { findBalanceMismatches } from '../../src/modules/posting/consistency.js';
import { postTransaction, voidTransaction } from '../../src/modules/posting/posting.service.js';
import { createFixtureBusiness, type Fixture } from './fixtures.js';
import { createTestDb } from './testDb.js';

const db = createTestDb();
let f: Fixture;

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const stockOf = async (godownId: string, itemId: string) => {
  const row = await db.stockBalance.findUnique({
    where: { godownId_itemId: { godownId, itemId } },
  });
  return row ? dec(row.quantity).toString() : 'missing';
};
const balanceOf = async (partyId: string) =>
  dec((await db.party.findUniqueOrThrow({ where: { id: partyId } })).balance).toFixed(2);

/** Stock 100 bori (4,000 kg) chana into G1 from the supplier, fully on credit. */
const stockUp = () =>
  postTransaction(db, f.owner, {
    type: 'PURCHASE',
    partyId: f.parties.supplier,
    lines: [
      {
        itemId: f.items.chana,
        godownId: f.godowns.g1,
        quantity: '100',
        unitId: f.units.bori,
        rate: '2400',
      },
    ],
  });

const expectAppError = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
  return error as AppError;
};

describe('purchase and sale posting', () => {
  it('purchase adds stock to the right godown and creates linked records', async () => {
    const { transaction: txn } = await postTransaction(db, f.owner, {
      type: 'PURCHASE',
      partyId: f.parties.supplier,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '25',
          unitId: f.units.bori,
          rate: '2400',
        },
      ],
      payment: { amount: '20000', mode: 'BANK' },
    });

    expect(txn).toMatchObject({ type: 'PURCHASE', status: 'POSTED', voucherNo: 1 });
    expect(dec(txn.totalAmount).toFixed(2)).toBe('60000.00');
    expect(dec(txn.lines[0]!.quantity).toString()).toBe('25');
    expect(dec(txn.lines[0]!.quantityBase).toString()).toBe('1000');

    // Stock movement is linked to both the transaction and its line.
    expect(txn.movements).toHaveLength(1);
    expect(txn.movements[0]).toMatchObject({
      type: 'PURCHASE_IN',
      godownId: f.godowns.g1,
      transactionId: txn.id,
      transactionLineId: txn.lines[0]!.id,
    });

    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('1000');
    expect(await stockOf(f.godowns.g2, f.items.chana)).toBe('0');
    expect(await balanceOf(f.parties.supplier)).toBe('-40000.00');
  });

  it('sale reduces stock and records partial payment and udhaar', async () => {
    await stockUp();
    const { transaction: txn } = await postTransaction(db, f.staff, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '10',
          unitId: f.units.bori,
          rate: '62',
          rateUnitId: f.units.kg,
        },
      ],
      payment: { amount: '10000', mode: 'CASH' },
    });

    expect(txn.voucherNo).toBe(2);
    expect(dec(txn.totalAmount).toFixed(2)).toBe('24800.00');
    expect(dec(txn.paidAmount).toFixed(2)).toBe('10000.00');
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('3600');

    const ledger = txn.ledgerEntries.map((e) => [
      e.type,
      dec(e.amount).toFixed(2),
      dec(e.balanceAfter).toFixed(2),
    ]);
    expect(ledger).toEqual([
      ['SALE', '24800.00', '24800.00'],
      ['PAYMENT_IN', '-10000.00', '14800.00'],
    ]);
    expect(await balanceOf(f.parties.customer)).toBe('14800.00');
  });

  it('tracks each customer outstanding independently across sales and payments', async () => {
    await stockUp();
    const sell = (partyId: string, bori: string, paid?: string) =>
      postTransaction(db, f.owner, {
        type: 'SALE',
        partyId,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: bori,
            unitId: f.units.bori,
            rate: '2500',
          },
        ],
        ...(paid && { payment: { amount: paid, mode: 'CASH' as const } }),
      });

    await postTransaction(db, f.owner, {
      type: 'OPENING_BALANCE',
      partyId: f.parties.customer,
      amount: '1500',
      direction: 'RECEIVABLE',
    });
    await sell(f.parties.customer, '4', '2000'); // +10,000 −2,000
    await sell(f.parties.customer2, '2'); // +5,000 on full credit
    await postTransaction(db, f.owner, {
      type: 'PAYMENT_IN',
      partyId: f.parties.customer,
      amount: '3500.75',
      mode: 'UPI',
    });

    expect(await balanceOf(f.parties.customer)).toBe('5999.25'); // 1500 + 8000 − 3500.75
    expect(await balanceOf(f.parties.customer2)).toBe('5000.00');

    const statement = await db.ledgerEntry.findMany({
      where: { businessId: f.businessId, partyId: f.parties.customer },
      orderBy: { createdAt: 'asc' },
    });
    expect(statement.map((e) => dec(e.balanceAfter).toFixed(2))).toEqual([
      '1500.00',
      '11500.00',
      '9500.00',
      '5999.25',
    ]);
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('3760'); // 4000 − 6 bori × 40
  });

  it('a stock transfer moves stock between godowns without touching money', async () => {
    await stockUp();
    const { transaction } = await postTransaction(db, f.staff, {
      type: 'STOCK_TRANSFER',
      lines: [
        {
          itemId: f.items.chana,
          fromGodownId: f.godowns.g1,
          toGodownId: f.godowns.g2,
          quantity: '2.5',
          unitId: f.units.quintal,
        },
      ],
    });
    expect(transaction.ledgerEntries).toEqual([]);
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('3750');
    expect(await stockOf(f.godowns.g2, f.items.chana)).toBe('250');
  });
});

describe('negative stock', () => {
  it('blocks a sale beyond available stock and writes nothing', async () => {
    await stockUp();
    const before = await db.business.findUniqueOrThrow({ where: { id: f.businessId } });

    const error = await expectAppError(
      postTransaction(db, f.owner, {
        type: 'SALE',
        partyId: f.parties.customer,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: '101',
            unitId: f.units.bori,
            rate: '2500',
          },
        ],
      }),
      'INSUFFICIENT_STOCK',
    );
    expect(error.details).toEqual([
      {
        godownId: f.godowns.g1,
        itemId: f.items.chana,
        available: '4000.000',
        required: '4040.000',
      },
    ]);

    // Atomic: no transaction, no movements, no ledger, no voucher number consumed.
    expect(await db.transaction.count({ where: { type: 'SALE' } })).toBe(0);
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('4000');
    expect(await balanceOf(f.parties.customer)).toBe('0.00');
    const after = await db.business.findUniqueOrThrow({ where: { id: f.businessId } });
    expect(after.voucherCounter).toBe(before.voucherCounter);
  });

  it('checks stock per godown, not across godowns', async () => {
    await stockUp(); // all stock is in G1
    await expectAppError(
      postTransaction(db, f.owner, {
        type: 'SALE',
        partyId: f.parties.customer,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g2,
            quantity: '1',
            unitId: f.units.bori,
            rate: '2500',
          },
        ],
      }),
      'INSUFFICIENT_STOCK',
    );
  });

  it('does not let staff override', async () => {
    await expectAppError(
      postTransaction(db, f.staff, {
        type: 'SALE',
        partyId: f.parties.customer,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: '1',
            unitId: f.units.bori,
            rate: '2500',
          },
        ],
        negativeStockOverride: { reason: 'Goods arrived, purchase not entered yet' },
      }),
      'FORBIDDEN',
    );
  });

  it('lets the owner override with a recorded reason', async () => {
    const { transaction } = await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '2',
          unitId: f.units.bori,
          rate: '2500',
        },
      ],
      negativeStockOverride: { reason: 'Truck unloaded, purchase bill not entered yet' },
    });
    expect(transaction).toMatchObject({
      negativeStockOverride: true,
      overrideReason: 'Truck unloaded, purchase bill not entered yet',
      overrideById: f.owner.userId,
    });
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('-80');
  });

  it('does not record an override that was not needed', async () => {
    await stockUp();
    const { transaction } = await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '1',
          unitId: f.units.bori,
          rate: '2500',
        },
      ],
      negativeStockOverride: { reason: 'Just in case' },
    });
    expect(transaction.negativeStockOverride).toBe(false);
    expect(transaction.overrideReason).toBeNull();
  });

  it('never oversells under concurrent sales', async () => {
    await stockUp(); // 100 bori
    const sale = (key: string) =>
      postTransaction(db, f.owner, {
        type: 'SALE',
        partyId: f.parties.customer,
        idempotencyKey: key,
        lines: [
          {
            itemId: f.items.chana,
            godownId: f.godowns.g1,
            quantity: '60',
            unitId: f.units.bori,
            rate: '2500',
          },
        ],
      });
    const results = await Promise.allSettled([sale('race-key-1'), sale('race-key-2')]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect((rejected!.reason as AppError).code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('1600');
    expect(await balanceOf(f.parties.customer)).toBe('150000.00');
  });
});

describe('idempotency', () => {
  it('posts once for a repeated idempotency key', async () => {
    await stockUp();
    const input = {
      type: 'SALE' as const,
      partyId: f.parties.customer,
      idempotencyKey: 'confirm-abc-123',
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '1',
          unitId: f.units.bori,
          rate: '2500',
        },
      ],
    };
    const first = await postTransaction(db, f.owner, input);
    const second = await postTransaction(db, f.owner, input);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(await db.transaction.count({ where: { type: 'SALE' } })).toBe(1);
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('3960');
  });
});

describe('voiding (history is kept, never deleted)', () => {
  it('reverses stock and udhaar with appended rows', async () => {
    await stockUp();
    const { transaction: sale } = await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '10',
          unitId: f.units.bori,
          rate: '2500',
        },
      ],
      payment: { amount: '5000', mode: 'CASH' },
    });

    const voided = await voidTransaction(db, f.owner, {
      transactionId: sale.id,
      reason: 'Wrong customer',
    });

    expect(voided).toMatchObject({
      status: 'VOID',
      voidReason: 'Wrong customer',
      voidedById: f.owner.userId,
    });
    expect(voided.movements.map((m) => [m.type, dec(m.quantityBase).toString()])).toEqual([
      ['SALE_OUT', '-400'],
      ['REVERSAL', '400'],
    ]);
    expect(voided.ledgerEntries).toHaveLength(4); // 2 original + 2 reversals
    expect(await stockOf(f.godowns.g1, f.items.chana)).toBe('4000');
    expect(await balanceOf(f.parties.customer)).toBe('0.00');

    await expectAppError(
      voidTransaction(db, f.owner, { transactionId: sale.id, reason: 'again' }),
      'CONFLICT',
    );
  });

  it('is owner-only', async () => {
    const { transaction } = await stockUp();
    await expectAppError(
      voidTransaction(db, f.staff, { transactionId: transaction.id, reason: 'oops' }),
      'FORBIDDEN',
    );
  });

  it('refuses to void a purchase whose stock has already been sold', async () => {
    const { transaction: purchase } = await stockUp();
    await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '90',
          unitId: f.units.bori,
          rate: '2500',
        },
      ],
    });
    await expectAppError(
      voidTransaction(db, f.owner, { transactionId: purchase.id, reason: 'Duplicate entry' }),
      'INSUFFICIENT_STOCK',
    );
    const still = await db.transaction.findUniqueOrThrow({ where: { id: purchase.id } });
    expect(still.status).toBe('POSTED');
  });
});

describe('business scoping', () => {
  it('cannot use another business’s items, godowns or parties', async () => {
    const other = await createFixtureBusiness(db, 'Other Traders');
    // Other business's actor tries to sell from THIS business's godown and item.
    await expectAppError(
      postTransaction(db, other.owner, {
        type: 'SALE',
        partyId: other.parties.customer,
        lines: [
          {
            itemId: f.items.chana,
            godownId: other.godowns.g1,
            quantity: '1',
            unitId: other.units.bori,
            rate: '1',
          },
        ],
      }),
      'VALIDATION_ERROR',
    );
    await expectAppError(
      postTransaction(db, other.owner, {
        type: 'PAYMENT_IN',
        partyId: f.parties.customer,
        amount: '10',
        mode: 'CASH',
      }),
      'VALIDATION_ERROR',
    );
    await expectAppError(
      voidTransaction(db, other.owner, {
        transactionId: (await stockUp()).transaction.id,
        reason: 'not mine',
      }),
      'NOT_FOUND',
    );
  });

  it('numbers vouchers per business', async () => {
    const other = await createFixtureBusiness(db, 'Other Traders');
    const a = await stockUp();
    const b = await postTransaction(db, other.owner, {
      type: 'OPENING_BALANCE',
      partyId: other.parties.customer,
      amount: '100',
      direction: 'RECEIVABLE',
    });
    expect(a.transaction.voucherNo).toBe(1);
    expect(b.transaction.voucherNo).toBe(1);
  });
});

describe('consistency', () => {
  it('cached balances always equal the movement and ledger history', async () => {
    await stockUp();
    await postTransaction(db, f.owner, {
      type: 'SALE',
      partyId: f.parties.customer,
      lines: [
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '3',
          unitId: f.units.bori,
          rate: '2500',
        },
        {
          itemId: f.items.chana,
          godownId: f.godowns.g1,
          quantity: '50',
          unitId: f.units.kg,
          rate: '62',
        },
      ],
      payment: { amount: '1000', mode: 'UPI' },
    });
    await postTransaction(db, f.owner, {
      type: 'STOCK_TRANSFER',
      lines: [
        {
          itemId: f.items.chana,
          fromGodownId: f.godowns.g1,
          toGodownId: f.godowns.g2,
          quantity: '10',
          unitId: f.units.bori,
        },
      ],
    });
    const { transaction } = await postTransaction(db, f.owner, {
      type: 'PAYMENT_OUT',
      partyId: f.parties.supplier,
      amount: '50000',
      mode: 'BANK',
    });
    await voidTransaction(db, f.owner, { transactionId: transaction.id, reason: 'Bounced' });

    expect(await findBalanceMismatches(db, f.businessId)).toEqual({ stock: [], parties: [] });
  });
});
