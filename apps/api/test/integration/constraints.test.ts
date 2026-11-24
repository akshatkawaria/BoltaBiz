import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { dec } from '../../src/domain/decimal.js';
import { resetAllData } from '../../src/lib/dbReset.js';
import { AppError } from '../../src/lib/errors.js';
import { createGodown, createItem, createUnit } from '../../src/modules/catalog/catalog.service.js';
import { postTransaction } from '../../src/modules/posting/posting.service.js';
import { createFixtureBusiness, type Fixture } from './fixtures.js';
import { createTestDb } from './testDb.js';

// These tests bypass the services and hit the database directly, to prove the rules hold
// even if application code has a bug.

const db = createTestDb();
let f: Fixture;

beforeEach(async () => {
  await resetAllData(db);
  f = await createFixtureBusiness(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const postSale = () =>
  postTransaction(db, f.owner, {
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
    negativeStockOverride: { reason: 'test setup' },
  });

describe('relationships created by catalog services', () => {
  it('creating an item adds its base unit (factor 1), its conversions and a zero balance per godown', async () => {
    const units = await db.itemUnit.findMany({
      where: { itemId: f.items.chana },
      include: { unit: true },
    });
    expect(Object.fromEntries(units.map((u) => [u.unit.code, dec(u.factor).toString()]))).toEqual({
      kg: '1',
      bori: '40',
      quintal: '100',
    });
    const balances = await db.stockBalance.findMany({ where: { itemId: f.items.chana } });
    expect(balances.map((b) => b.godownId).sort()).toEqual([f.godowns.g1, f.godowns.g2].sort());
  });

  it('creating a godown adds a zero balance for every existing item', async () => {
    const g3 = await createGodown(db, f.businessId, { code: 'G3', name: 'Naya Godown' });
    expect(await db.stockBalance.count({ where: { godownId: g3.id } })).toBe(2);
  });

  it('the same unit can have different sizes for different products', async () => {
    const bori = await db.itemUnit.findMany({
      where: { unitId: f.units.bori },
      include: { item: true },
    });
    expect(Object.fromEntries(bori.map((u) => [u.item.name, dec(u.factor).toString()]))).toEqual({
      Chana: '40',
      Cheeni: '50',
    });
  });

  it('rejects an item using another business’s unit', async () => {
    const other = await createFixtureBusiness(db, 'Other');
    await expect(
      createItem(db, f.businessId, { name: 'Moong', baseUnitId: other.units.kg }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('unit codes are unique per business, not globally', async () => {
    await expect(
      createUnit(db, f.businessId, { code: 'bori', name: 'Bori 2', kind: 'COUNT' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const other = await db.business.create({ data: { name: 'Another' } });
    await expect(
      createUnit(db, other.id, { code: 'bori', name: 'Bori', kind: 'COUNT' }),
    ).resolves.toBeTruthy();
  });

  it('rejects a duplicate item name in the same business', async () => {
    await expect(
      createItem(db, f.businessId, { name: 'Chana', baseUnitId: f.units.kg }),
    ).rejects.toBeInstanceOf(AppError);
  });
});

describe('tenant isolation enforced by composite foreign keys', () => {
  it('rejects a stock balance pointing at another business’s item', async () => {
    const other = await createFixtureBusiness(db, 'Other');
    await expect(
      db.stockBalance.create({
        data: {
          businessId: f.businessId,
          godownId: f.godowns.g1,
          itemId: other.items.chana,
          quantity: '0',
        },
      }),
    ).rejects.toThrow();
  });

  it('rejects a transaction naming another business’s party', async () => {
    const other = await createFixtureBusiness(db, 'Other');
    await expect(
      db.transaction.create({
        data: {
          businessId: f.businessId,
          voucherNo: 999,
          type: 'PAYMENT_IN',
          occurredAt: new Date(),
          partyId: other.parties.customer,
          totalAmount: '10',
          paidAmount: '10',
          paymentMode: 'CASH',
          createdById: f.owner.userId,
        },
      }),
    ).rejects.toThrow();
  });
});

describe('CHECK constraints', () => {
  it('rejects a non-positive conversion factor', async () => {
    const tin = await createUnit(db, f.businessId, { code: 'tin', name: 'Tin', kind: 'COUNT' });
    await expect(
      db.itemUnit.create({
        data: { businessId: f.businessId, itemId: f.items.chana, unitId: tin.id, factor: '0' },
      }),
    ).rejects.toThrow(/item_units_factor_positive/);
  });

  const baseTxn = () => ({
    businessId: f.businessId,
    voucherNo: 500,
    occurredAt: new Date(),
    createdById: f.owner.userId,
  });

  it('rejects paying more than the total', async () => {
    await expect(
      db.transaction.create({
        data: {
          ...baseTxn(),
          type: 'SALE',
          partyId: f.parties.customer,
          totalAmount: '100',
          paidAmount: '150',
          paymentMode: 'CASH',
        },
      }),
    ).rejects.toThrow(/transactions_paid_not_above_total/);
  });

  it('rejects a credit sale with no party', async () => {
    await expect(
      db.transaction.create({
        data: { ...baseTxn(), type: 'SALE', totalAmount: '100', paidAmount: '0' },
      }),
    ).rejects.toThrow(/transactions_credit_requires_party/);
  });

  it('rejects a negative stock override without a reason', async () => {
    await expect(
      db.transaction.create({
        data: {
          ...baseTxn(),
          type: 'SALE',
          partyId: f.parties.customer,
          totalAmount: '0',
          negativeStockOverride: true,
          overrideById: f.owner.userId,
        },
      }),
    ).rejects.toThrow(/transactions_override_has_reason/);
  });
});

describe('posted history is append-only', () => {
  it('stock movements cannot be updated or deleted', async () => {
    const { transaction } = await postSale();
    const id = transaction.movements[0]!.id;
    await expect(
      db.stockMovement.update({ where: { id }, data: { quantityBase: '-1' } }),
    ).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
    await expect(db.stockMovement.delete({ where: { id } })).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
  });

  it('ledger entries cannot be updated or deleted', async () => {
    const { transaction } = await postSale();
    const id = transaction.ledgerEntries[0]!.id;
    await expect(db.ledgerEntry.update({ where: { id }, data: { amount: '1' } })).rejects.toThrow(
      /BOLTABIZ_IMMUTABLE/,
    );
    await expect(db.ledgerEntry.deleteMany({ where: { id } })).rejects.toThrow(
      /BOLTABIZ_IMMUTABLE/,
    );
  });

  it('transaction lines cannot be edited', async () => {
    const { transaction } = await postSale();
    await expect(
      db.transactionLine.update({ where: { id: transaction.lines[0]!.id }, data: { rate: '1' } }),
    ).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
  });

  it('transactions cannot be deleted or have their amounts edited', async () => {
    const { transaction } = await postSale();
    await expect(db.transaction.delete({ where: { id: transaction.id } })).rejects.toThrow(
      /BOLTABIZ_IMMUTABLE/,
    );
    await expect(
      db.transaction.update({ where: { id: transaction.id }, data: { totalAmount: '1' } }),
    ).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
    // Harmless metadata may still change.
    await expect(
      db.transaction.update({
        where: { id: transaction.id },
        data: { notes: 'Delivered by tempo' },
      }),
    ).resolves.toBeTruthy();
  });

  it('master data referenced by history cannot be deleted', async () => {
    await postSale();
    await expect(db.item.delete({ where: { id: f.items.chana } })).rejects.toThrow();
    await expect(db.party.delete({ where: { id: f.parties.customer } })).rejects.toThrow();
  });
});
