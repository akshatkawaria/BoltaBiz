import type { ActorContext } from '../../src/lib/context.js';
import type { Db } from '../../src/lib/prisma.js';
import {
  createGodown,
  createItem,
  createParty,
  createUnit,
} from '../../src/modules/catalog/catalog.service.js';

let counter = 0;

/**
 * A small, self-contained business:
 * units kg / quintal / bori; godowns G1, G2; Chana (bori = 40 kg), Cheeni (bori = 50 kg);
 * a customer, a supplier, and a party that is both. Owner and staff actors.
 */
export async function createFixtureBusiness(db: Db, name = 'Fixture Traders') {
  counter += 1;
  const business = await db.business.create({ data: { name } });
  const businessId = business.id;
  const [ownerUser, staffUser] = await Promise.all([
    db.user.create({ data: { phone: `91000${String(counter).padStart(5, '0')}`, name: 'Owner' } }),
    db.user.create({ data: { phone: `92000${String(counter).padStart(5, '0')}`, name: 'Staff' } }),
  ]);
  await db.membership.createMany({
    data: [
      { businessId, userId: ownerUser.id, role: 'OWNER' },
      { businessId, userId: staffUser.id, role: 'STAFF' },
    ],
  });

  const kg = await createUnit(db, businessId, { code: 'kg', name: 'Kilogram', kind: 'MASS' });
  const quintal = await createUnit(db, businessId, {
    code: 'quintal',
    name: 'Quintal',
    kind: 'MASS',
  });
  const bori = await createUnit(db, businessId, { code: 'bori', name: 'Bori', kind: 'COUNT' });

  const g1 = await createGodown(db, businessId, { code: 'G1', name: 'Godown 1' });
  const g2 = await createGodown(db, businessId, { code: 'G2', name: 'Godown 2' });

  const chana = await createItem(db, businessId, {
    name: 'Chana',
    baseUnitId: kg.id,
    units: [
      { unitId: bori.id, factor: '40' },
      { unitId: quintal.id, factor: '100' },
    ],
  });
  const cheeni = await createItem(db, businessId, {
    name: 'Cheeni',
    baseUnitId: kg.id,
    units: [{ unitId: bori.id, factor: '50' }],
  });

  const customer = await createParty(db, businessId, { name: 'Sharma Kirana', type: 'CUSTOMER' });
  const customer2 = await createParty(db, businessId, { name: 'Gupta Store', type: 'CUSTOMER' });
  const supplier = await createParty(db, businessId, { name: 'Om Dal Mill', type: 'SUPPLIER' });

  const owner: ActorContext = { businessId, userId: ownerUser.id, role: 'OWNER' };
  const staff: ActorContext = { businessId, userId: staffUser.id, role: 'STAFF' };

  return {
    businessId,
    owner,
    staff,
    units: { kg: kg.id, quintal: quintal.id, bori: bori.id },
    godowns: { g1: g1.id, g2: g2.id },
    items: { chana: chana.id, cheeni: cheeni.id },
    parties: { customer: customer.id, customer2: customer2.id, supplier: supplier.id },
  };
}

export type Fixture = Awaited<ReturnType<typeof createFixtureBusiness>>;
