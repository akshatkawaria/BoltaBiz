import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { signToken } from '../../../src/lib/tokens.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createFixtureBusiness, type Fixture } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, TEST_SECRET } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);
let seed: DemoSeedResult;
let other: Fixture;
let otherPhone: string;

beforeAll(async () => {
  await resetAllData(db);
  seed = await seedDemo(db);
  other = await createFixtureBusiness(db, 'Other Traders');
  otherPhone = (await db.user.findUniqueOrThrow({ where: { id: other.owner.userId } })).phone;
});

afterAll(async () => {
  await db.$disconnect();
});

describe('demo login and session', () => {
  it('logs in a seeded user and returns the business context', async () => {
    const res = await request(app)
      .post('/api/v1/auth/demo-login')
      .send({ phone: DEMO.owner.phone });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      user: { name: DEMO.owner.name, phone: DEMO.owner.phone },
      business: { id: seed.businessId, name: DEMO.business.name },
      role: 'OWNER',
    });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/bb_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('GET /auth/me returns the current session', async () => {
    const agent = await loginAs(app, DEMO.staff.phone);
    const res = await agent.get('/api/v1/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('STAFF');
  });

  it('rejects unknown and malformed phone numbers', async () => {
    const unknown = await request(app)
      .post('/api/v1/auth/demo-login')
      .send({ phone: '9999999999' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('UNAUTHENTICATED');
    const malformed = await request(app).post('/api/v1/auth/demo-login').send({ phone: '12' });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lists demo accounts for the login screen', async () => {
    const res = await request(app).get('/api/v1/auth/demo-accounts');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ phone: DEMO.owner.phone, role: 'OWNER' })]),
    );
  });

  it('hides demo login when disabled', async () => {
    const locked = buildApp(db, { demoLoginEnabled: false });
    expect(
      (await request(locked).post('/api/v1/auth/demo-login').send({ phone: DEMO.owner.phone }))
        .status,
    ).toBe(404);
    expect((await request(locked).get('/api/v1/auth/demo-accounts')).status).toBe(404);
  });

  it('logout clears the session', async () => {
    const agent = await loginAs(app, DEMO.owner.phone);
    expect((await agent.post('/api/v1/auth/logout')).status).toBe(204);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });
});

describe('protected endpoints', () => {
  it('require a session', async () => {
    for (const path of [
      '/godowns',
      '/items',
      '/parties',
      '/transactions',
      '/inventory/stock',
      '/dashboard/summary',
    ]) {
      const res = await request(app).get(`/api/v1${path}`);
      expect(res.status, path).toBe(401);
    }
  });

  it('reject forged, expired and wrong-type tokens', async () => {
    const forged = `bb_session=${signToken('session', { sub: seed.owner.userId, bid: seed.businessId }, 'w'.repeat(32), 60)}`;
    const expired = `bb_session=${signToken('session', { sub: seed.owner.userId, bid: seed.businessId }, TEST_SECRET, 60, Date.now() - 120_000)}`;
    const preview = `bb_session=${signToken('preview', { sub: seed.owner.userId, bid: seed.businessId }, TEST_SECRET, 60)}`;
    for (const cookie of [forged, expired, preview]) {
      expect((await request(app).get('/api/v1/godowns').set('Cookie', cookie)).status).toBe(401);
    }
  });

  it('reject a valid token for a business the user does not belong to', async () => {
    const cookie = `bb_session=${signToken('session', { sub: seed.owner.userId, bid: other.businessId }, TEST_SECRET, 60)}`;
    expect((await request(app).get('/api/v1/godowns').set('Cookie', cookie)).status).toBe(401);
  });

  it('enforce owner-only actions', async () => {
    const staff = await loginAs(app, DEMO.staff.phone);
    const res = await staff.post('/api/v1/godowns').send({ code: 'G9', name: 'Staff Godown' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('return 401 for unknown API routes when logged out, and 404 once logged in', async () => {
    // Deny by default: an anonymous caller cannot probe which API routes exist.
    expect((await request(app).get('/api/v1/nope')).status).toBe(401);
    const owner = await loginAs(app, DEMO.owner.phone);
    const res = await owner.get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('require JSON bodies on writes', async () => {
    const res = await request(app)
      .post('/api/v1/auth/demo-login')
      .type('form')
      .send(`phone=${DEMO.owner.phone}`);
    expect(res.status).toBe(415);
  });
});

describe('business isolation', () => {
  it('lists only the session business’s data', async () => {
    const owner = await loginAs(app, DEMO.owner.phone);
    const godowns = await owner.get('/api/v1/godowns');
    expect(godowns.body.data.map((g: { id: string }) => g.id).sort()).toEqual(
      Object.values(seed.ids.godowns).sort(),
    );
    const parties = await owner.get('/api/v1/parties');
    expect(parties.body.data.map((p: { id: string }) => p.id)).not.toContain(
      other.parties.customer,
    );
  });

  it('returns 404 for another business’s records', async () => {
    const owner = await loginAs(app, DEMO.owner.phone);
    expect((await owner.get(`/api/v1/items/${other.items.chana}`)).status).toBe(404);
    expect((await owner.get(`/api/v1/parties/${other.parties.customer}`)).status).toBe(404);
    expect((await owner.get(`/api/v1/parties/${other.parties.customer}/ledger`)).status).toBe(404);
    expect(
      (await owner.patch(`/api/v1/godowns/${other.godowns.g1}`).send({ name: 'Hijacked' })).status,
    ).toBe(404);
    expect((await owner.delete(`/api/v1/parties/${other.parties.customer}`)).status).toBe(404);
  });

  it('cannot post using another business’s ids, or read or void its transactions', async () => {
    const owner = await loginAs(app, DEMO.owner.phone);
    const res = await owner.post('/api/v1/payments/preview').send({
      type: 'PAYMENT_IN',
      partyId: other.parties.customer,
      amount: '100',
      mode: 'CASH',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Unknown party/);

    const otherAgent = await loginAs(app, otherPhone);
    const { posted } = await previewAndPost(otherAgent, '/payments', {
      type: 'PAYMENT_IN',
      partyId: other.parties.customer,
      amount: '100',
      mode: 'CASH',
    });
    expect(posted.status).toBe(201);
    const otherTxnId = posted.body.data.id as string;
    expect((await owner.get(`/api/v1/transactions/${otherTxnId}`)).status).toBe(404);
    expect(
      (await owner.post(`/api/v1/transactions/${otherTxnId}/void`).send({ reason: 'not mine' }))
        .status,
    ).toBe(404);
    const history = await owner.get('/api/v1/transactions?limit=100');
    expect(history.body.data.map((t: { id: string }) => t.id)).not.toContain(otherTxnId);
  });

  it('a preview token from one user cannot be used by another', async () => {
    const owner = await loginAs(app, DEMO.owner.phone);
    const staff = await loginAs(app, DEMO.staff.phone);
    const preview = await owner.post('/api/v1/payments/preview').send({
      type: 'PAYMENT_IN',
      partyId: seed.ids.parties.gupta,
      amount: '100',
      mode: 'CASH',
    });
    const res = await staff
      .post('/api/v1/payments')
      .set('Idempotency-Key', 'cross-user-1')
      .send(preview.body.data.confirm);
    expect(res.status).toBe(428);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
  });
});

describe('login rate limit', () => {
  it('throttles repeated demo-login attempts', async () => {
    const limited = buildApp(db, { loginRatePerMinute: 2 });
    const attempt = () =>
      request(limited).post('/api/v1/auth/demo-login').send({ phone: '9999999999' });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const third = await attempt();
    expect(third.status).toBe(429);
    expect(third.headers['retry-after']).toBeTruthy();
  });
});
