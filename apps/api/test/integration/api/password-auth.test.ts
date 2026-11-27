import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { hashPassword, verifyPassword } from '../../../src/lib/password.js';
import { createBusiness } from '../../../src/seed/business.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs } from './helpers.js';

const db = createTestDb();
// Demo login off, as in production: password login must work on its own.
const app = () => buildApp(db, { demoLoginEnabled: false });

beforeEach(async () => {
  await resetAllData(db);
});
afterAll(async () => {
  await db.$disconnect();
});

const PASSWORD = 'mandi-se-maal-2026';
async function freshBusiness() {
  return createBusiness(db, {
    businessName: 'Lakshmi Grain Store',
    ownerName: 'Lakshmi',
    ownerPhone: '9123456780',
    ownerPassword: PASSWORD,
  });
}
const login = (agent: ReturnType<typeof request.agent>, phone: string, password: string) =>
  agent.post('/api/v1/auth/login').send({ phone, password });

describe('password hashing', () => {
  it('verifies the right password only, and never a missing hash', async () => {
    const hash = await hashPassword('correct horse');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('wrong horse', hash)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
  });
});

describe('a fresh business with password login (demo login disabled)', () => {
  it('bootstraps the owner, units and a godown, and logs in with the password', async () => {
    await freshBusiness();
    const a = app();
    expect((await request(a).get('/api/v1/auth/config')).body.data).toEqual({ demoLogin: false });
    expect(
      (await request(a).post('/api/v1/auth/demo-login').send({ phone: '9123456780' })).status,
    ).toBe(404);

    const agent = request.agent(a);
    const res = await login(agent, '9123456780', PASSWORD);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      role: 'OWNER',
      business: { name: 'Lakshmi Grain Store' },
    });
    const units = (await agent.get('/api/v1/units')).body.data
      .map((u: { code: string }) => u.code)
      .sort();
    expect(units).toEqual(['bori', 'katta', 'kg', 'quintal']);
    expect((await agent.get('/api/v1/godowns')).body.data).toEqual([
      expect.objectContaining({ code: 'G1' }),
    ]);
  });

  it('gives the same answer for an unknown phone and a wrong password', async () => {
    await freshBusiness();
    const wrong = await login(request.agent(app()), '9123456780', 'not-the-password');
    const unknown = await login(request.agent(app()), '9000099999', 'not-the-password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('changes the own password only with the current one', async () => {
    await freshBusiness();
    const agent = request.agent(app());
    await login(agent, '9123456780', PASSWORD);
    expect(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: 'nope', newPassword: 'a-new-passphrase' })
      ).status,
    ).toBe(403);
    expect(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: PASSWORD, newPassword: 'short' })
      ).status,
    ).toBe(400);
    expect(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: PASSWORD, newPassword: 'a-new-passphrase' })
      ).status,
    ).toBe(204);
    expect((await login(request.agent(app()), '9123456780', PASSWORD)).status).toBe(401);
    expect((await login(request.agent(app()), '9123456780', 'a-new-passphrase')).status).toBe(200);
  });
});

describe('team (owner only)', () => {
  it('adds staff who can log in with their own password; staff cannot manage the team', async () => {
    await freshBusiness();
    const owner = request.agent(app());
    await login(owner, '9123456780', PASSWORD);
    const added = await owner
      .post('/api/v1/team')
      .send({ name: 'Ramu', phone: '9123456781', password: 'ramu-ki-chabi' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(
      (
        await owner
          .post('/api/v1/team')
          .send({ name: 'Ramu', phone: '9123456781', password: 'ramu-ki-chabi' })
      ).status,
    ).toBe(409);

    const team = (await owner.get('/api/v1/team')).body.data;
    expect(team).toEqual([
      expect.objectContaining({ name: 'Lakshmi', role: 'OWNER', hasPassword: true }),
      expect.objectContaining({ name: 'Ramu', role: 'STAFF', hasPassword: true }),
    ]);
    expect(JSON.stringify(team)).not.toMatch(/scrypt/); // hashes never leave the server

    const staff = request.agent(app());
    const res = await login(staff, '9123456781', 'ramu-ki-chabi');
    expect(res.body.data.role).toBe('STAFF');
    expect((await staff.get('/api/v1/team')).status).toBe(403);
    expect(
      (
        await staff
          .post('/api/v1/team')
          .send({ name: 'X', phone: '9123456782', password: 'xxxxxxxx' })
      ).status,
    ).toBe(403);

    // The owner resets a forgotten staff password.
    const ramuId = team[1].userId;
    expect(
      (await owner.post(`/api/v1/team/${ramuId}/password`).send({ password: 'naya-password-1' }))
        .status,
    ).toBe(204);
    expect((await login(request.agent(app()), '9123456781', 'ramu-ki-chabi')).status).toBe(401);
    expect((await login(request.agent(app()), '9123456781', 'naya-password-1')).status).toBe(200);
  });

  it('does not let an owner reset another owner, or touch other businesses', async () => {
    await freshBusiness();
    await seedDemo(db);
    const owner = request.agent(app());
    await login(owner, '9123456780', PASSWORD);
    const demoOwner = await db.user.findUniqueOrThrow({ where: { phone: DEMO.owner.phone } });
    expect(
      (await owner.post(`/api/v1/team/${demoOwner.id}/password`).send({ password: 'hijacked-1' }))
        .status,
    ).toBe(404);
    const second = await owner
      .post('/api/v1/team')
      .send({ name: 'Partner', phone: '9123456783', role: 'OWNER', password: 'partner-pass-1' });
    expect(second.status).toBe(201);
    expect(
      (
        await owner
          .post(`/api/v1/team/${second.body.data.userId}/password`)
          .send({ password: 'hijacked-1' })
      ).status,
    ).toBe(403);
  });

  it('keeps demo login working where it is enabled', async () => {
    await seedDemo(db);
    const agent = await loginAs(buildApp(db), DEMO.owner.phone);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
  });

  it('never lets an owner set or reset the password of someone from another business', async () => {
    await freshBusiness();
    await seedDemo(db); // the demo owner has an account (and a business) but no password
    const owner = request.agent(app());
    await login(owner, '9123456780', PASSWORD);
    // Adding the demo owner as staff links them, but must not set their password.
    const added = await owner
      .post('/api/v1/team')
      .send({ name: 'Suresh', phone: DEMO.owner.phone, password: 'attacker-chosen-1' });
    expect(added.status).toBe(201);
    expect((await login(request.agent(app()), DEMO.owner.phone, 'attacker-chosen-1')).status).toBe(
      401,
    );
    const demoOwner = await db.user.findUniqueOrThrow({ where: { phone: DEMO.owner.phone } });
    expect(demoOwner.passwordHash).toBeNull();
    // And resetting it is refused: they belong to another business.
    const reset = await owner
      .post(`/api/v1/team/${demoOwner.id}/password`)
      .send({ password: 'attacker-chosen-2' });
    expect(reset.status).toBe(403);
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: demoOwner.id } })).passwordHash,
    ).toBeNull();
  });

  it('lets someone in two businesses pick one, naming them only after the password is right', async () => {
    await freshBusiness();
    await createBusiness(db, {
      businessName: 'Lakshmi Dal Mill',
      ownerName: 'Lakshmi',
      ownerPhone: '9123456780',
      ownerPassword: 'ignored-existing-password-kept',
    });
    const wrong = await login(request.agent(app()), '9123456780', 'nope-nope-nope');
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toMatch(/Lakshmi/);

    const choose = await login(request.agent(app()), '9123456780', PASSWORD);
    expect(choose.status).toBe(400);
    const names = choose.body.error.details.businesses.map((b: { name: string }) => b.name).sort();
    expect(names).toEqual(['Lakshmi Dal Mill', 'Lakshmi Grain Store']);
    const mill = choose.body.error.details.businesses.find(
      (b: { name: string }) => b.name === 'Lakshmi Dal Mill',
    );
    const agent = request.agent(app());
    const ok = await agent
      .post('/api/v1/auth/login')
      .send({ phone: '9123456780', password: PASSWORD, businessId: mill.id });
    expect(ok.status).toBe(200);
    expect(ok.body.data.business.name).toBe('Lakshmi Dal Mill');
  });
});
