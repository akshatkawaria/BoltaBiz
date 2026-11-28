import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, type Agent } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);
let seed: DemoSeedResult;
let owner: Agent;
let staff: Agent;

beforeAll(async () => {
  await resetAllData(db);
  seed = await seedDemo(db);
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('godowns', () => {
  it('create, read, update, and delete when unused', async () => {
    const created = await owner
      .post('/api/v1/godowns')
      .send({ code: 'g3', name: 'Naya Godown', nameHi: 'नया गोदाम' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ code: 'G3', name: 'Naya Godown', isActive: true });
    const id = created.body.data.id as string;

    // New godown gets a zero stock row for every item.
    const stock = await owner.get(`/api/v1/inventory/stock?godownId=${id}`);
    expect(stock.body.data).toHaveLength(6);

    expect((await owner.get(`/api/v1/godowns/${id}`)).body.data.name).toBe('Naya Godown');
    const updated = await owner
      .patch(`/api/v1/godowns/${id}`)
      .send({ name: 'Gaon Godown', isActive: false });
    expect(updated.body.data).toMatchObject({ name: 'Gaon Godown', isActive: false });

    expect((await owner.delete(`/api/v1/godowns/${id}`)).status).toBe(204);
    expect((await owner.get(`/api/v1/godowns/${id}`)).status).toBe(404);
  });

  it('rejects duplicates and deleting a godown with history', async () => {
    const dup = await owner.post('/api/v1/godowns').send({ code: 'G1', name: 'Duplicate' });
    expect(dup.status).toBe(409);
    const used = await owner.delete(`/api/v1/godowns/${seed.ids.godowns.G1}`);
    expect(used.status).toBe(409);
    expect(used.body.error.message).toMatch(/history/);
  });

  it('validates input', async () => {
    const res = await owner.post('/api/v1/godowns').send({ code: 'way too long code', name: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual([
      'code',
      'name',
    ]);
  });
});

describe('products and unit conversions', () => {
  it('creates a product with its own bag size and lists it', async () => {
    const res = await owner.post('/api/v1/items').send({
      name: 'Masoor Dal',
      nameHi: 'मसूर दाल',
      baseUnitId: seed.ids.units.kg,
      aliases: ['masoor', 'Lal Dal'],
      units: [
        { unitId: seed.ids.units.bori, factor: '35' },
        { unitId: seed.ids.units.quintal, factor: 100 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.units).toEqual([
      expect.objectContaining({ code: 'kg', factor: '1', isBase: true }),
      expect.objectContaining({ code: 'bori', factor: '35', isBase: false }),
      expect.objectContaining({ code: 'quintal', factor: '100', isBase: false }),
    ]);
    expect(res.body.data.aliases).toEqual(expect.arrayContaining(['masoor', 'lal dal', 'मसूर दाल']));

    const search = await owner.get('/api/v1/items?q=Lal%20Dal');
    expect(search.body.data.map((i: { name: string }) => i.name)).toEqual(['Masoor Dal']);
  });

  it('adds package sizes but never the same one twice', async () => {
    const item = seed.ids.items.chawal; // has katta and quintal, not bori
    const added = await owner
      .post(`/api/v1/items/${item}/units`)
      .send({ unitId: seed.ids.units.bori, factor: '50' });
    expect(added.status).toBe(201);
    expect(added.body.data.units.map((u: { code: string }) => u.code)).toContain('bori');

    // A second bori size is a separate package (30 and 50 kg bori); 50 stays the default.
    const second = await owner
      .post(`/api/v1/items/${item}/units`)
      .send({ unitId: seed.ids.units.bori, factor: '45' });
    expect(second.status).toBe(201);
    expect(
      second.body.data.sizes
        .filter((u: { code: string }) => u.code === 'bori')
        .map((u: { factor: string; isDefault: boolean }) => [u.factor, u.isDefault]),
    ).toEqual([
      ['45', false],
      ['50', true],
    ]);

    const again = await owner
      .post(`/api/v1/items/${item}/units`)
      .send({ unitId: seed.ids.units.bori, factor: '50' });
    expect(again.status).toBe(409);

    const bad = await owner
      .post(`/api/v1/items/${item}/units`)
      .send({ unitId: seed.ids.units.kg, factor: '0' });
    expect(bad.status).toBe(400);
  });

  it('updates descriptive fields and can deactivate', async () => {
    const res = await owner
      .patch(`/api/v1/items/${seed.ids.items.moong}`)
      .send({ category: 'Pulses', isActive: false });
    expect(res.body.data).toMatchObject({ category: 'Pulses', isActive: false });
    const active = await owner.get('/api/v1/items');
    expect(active.body.data.map((i: { id: string }) => i.id)).not.toContain(seed.ids.items.moong);
    const all = await owner.get('/api/v1/items?includeInactive=true');
    expect(all.body.data.map((i: { id: string }) => i.id)).toContain(seed.ids.items.moong);
    await owner.patch(`/api/v1/items/${seed.ids.items.moong}`).send({ isActive: true });
  });

  it('only the owner manages products', async () => {
    const res = await staff
      .post('/api/v1/items')
      .send({ name: 'Rajma', baseUnitId: seed.ids.units.kg });
    expect(res.status).toBe(403);
    expect((await staff.get('/api/v1/items')).status).toBe(200);
  });

  it('refuses to delete a product with history', async () => {
    expect((await owner.delete(`/api/v1/items/${seed.ids.items.chana}`)).status).toBe(409);
  });
});

describe('customers and suppliers', () => {
  it('create, filter, update, and delete when unused', async () => {
    const created = await staff.post('/api/v1/parties').send({
      name: 'Agarwal Kirana',
      type: 'CUSTOMER',
      phone: '9876500099',
      aliases: ['agarwal ji'],
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ balance: '0.00', balanceDirection: 'SETTLED' });
    const id = created.body.data.id as string;

    const customers = await owner.get('/api/v1/parties?type=CUSTOMER');
    const names = customers.body.data.map((p: { name: string }) => p.name);
    expect(names).toContain('Agarwal Kirana');
    expect(names).toContain('Bansal Traders'); // BOTH counts as a customer
    expect(names).not.toContain('Om Dal Mill');

    const byAlias = await owner.get('/api/v1/parties?q=Agarwal%20Ji');
    expect(byAlias.body.data).toHaveLength(1);

    const updated = await staff.patch(`/api/v1/parties/${id}`).send({ type: 'BOTH', phone: null });
    expect(updated.body.data).toMatchObject({ type: 'BOTH', phone: null });

    expect((await owner.delete(`/api/v1/parties/${id}`)).status).toBe(204);
  });

  it('shows balances with direction and refuses to delete a party with history', async () => {
    const sharma = await owner.get(`/api/v1/parties/${seed.ids.parties.sharma}`);
    expect(sharma.body.data).toMatchObject({ balance: '38050.00', balanceDirection: 'RECEIVABLE' });
    const om = await owner.get(`/api/v1/parties/${seed.ids.parties.omDalMill}`);
    expect(om.body.data).toMatchObject({ balance: '-117000.00', balanceDirection: 'PAYABLE' });
    expect((await owner.delete(`/api/v1/parties/${seed.ids.parties.sharma}`)).status).toBe(409);
  });
});

describe('units', () => {
  it('lists and creates units', async () => {
    const list = await owner.get('/api/v1/units');
    expect(list.body.data.map((u: { code: string }) => u.code)).toEqual([
      'bori',
      'katta',
      'kg',
      'quintal',
    ]);
    const created = await owner
      .post('/api/v1/units')
      .send({ code: 'Packet', name: 'Packet', kind: 'COUNT' });
    expect(created.status).toBe(201);
    expect(created.body.data.code).toBe('packet');
  });
});
