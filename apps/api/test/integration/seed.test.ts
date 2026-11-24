import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec } from '../../src/domain/decimal.js';
import { resetAllData } from '../../src/lib/dbReset.js';
import { findBalanceMismatches } from '../../src/modules/posting/consistency.js';
import { seedDemo, type DemoSeedResult } from '../../src/seed/demoData.js';
import { createTestDb } from './testDb.js';

const db = createTestDb();
let seed: DemoSeedResult;

beforeAll(async () => {
  await resetAllData(db);
  seed = await seedDemo(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('demo seed', () => {
  it('creates one business with two godowns, products, units and parties', async () => {
    const where = { businessId: seed.businessId };
    expect(await db.godown.count({ where })).toBe(2);
    expect(await db.item.count({ where })).toBe(6);
    expect(await db.unit.count({ where })).toBe(4);
    expect(await db.party.count({ where })).toBe(9);
    expect(await db.membership.count({ where })).toBe(2);
  });

  it('has the expected stock per godown', async () => {
    const qty = async (godown: 'G1' | 'G2', item: keyof DemoSeedResult['ids']['items']) => {
      const row = await db.stockBalance.findUniqueOrThrow({
        where: {
          godownId_itemId: { godownId: seed.ids.godowns[godown], itemId: seed.ids.items[item] },
        },
      });
      return dec(row.quantity).toString();
    };
    expect(await qty('G1', 'chana')).toBe('2800'); // 80 bori − 10 sold, × 40 kg
    expect(await qty('G1', 'toor')).toBe('3000'); // 60 + 40 bori purchased, × 30 kg
    expect(await qty('G1', 'gehun')).toBe('5000'); // 120 − 20 transferred, × 50 kg
    expect(await qty('G2', 'gehun')).toBe('4000'); // 60 + 20, × 50 kg
    expect(await qty('G2', 'chawal')).toBe('2500'); // 100 katta × 25 kg
  });

  it('has the expected udhaar and payables', async () => {
    const bal = async (p: keyof DemoSeedResult['ids']['parties']) =>
      dec(
        (await db.party.findUniqueOrThrow({ where: { id: seed.ids.parties[p] } })).balance,
      ).toFixed(2);
    expect(await bal('sharma')).toBe('38050.00'); // 12,500 + 35,550 − 10,000
    expect(await bal('gupta')).toBe('1800.00'); // 4,800 − 3,000
    expect(await bal('omDalMill')).toBe('-117000.00'); // −35,000 − 1,32,000 + 50,000
  });

  it('is internally consistent', async () => {
    expect(await findBalanceMismatches(db, seed.businessId)).toEqual({ stock: [], parties: [] });
  });
});
