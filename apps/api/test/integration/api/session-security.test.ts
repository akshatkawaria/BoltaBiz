import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { MAX_FAILED_LOGINS } from '../../../src/modules/auth/auth.service.js';
import { createBusiness } from '../../../src/seed/business.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp } from './helpers.js';

const db = createTestDb();
const PASSWORD = 'mandi-se-maal-2026';
const OWNER_PHONE = '9123456780';

beforeEach(async () => {
  await resetAllData(db);
});
afterAll(async () => {
  await db.$disconnect();
});

const passwordBusiness = () =>
  createBusiness(db, {
    businessName: 'Lakshmi Grain Store',
    ownerName: 'Lakshmi',
    ownerPhone: OWNER_PHONE,
    ownerPassword: PASSWORD,
  });

/** The session cookie from a login response, as a `name=value` request header. */
const cookieOf = (res: request.Response) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0] ?? '';
  return raw.split(';')[0]!;
};

const login = (app: ReturnType<typeof buildApp>, password = PASSWORD) =>
  request(app).post('/api/v1/auth/login').send({ phone: OWNER_PHONE, password });

describe('server-side sessions', () => {
  it('logout ends the session on the server: a copied cookie stops working', async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    const res = await login(app);
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)).status).toBe(204);
    // The same cookie, replayed after logout (e.g. copied from the browser), is refused.
    const replay = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(replay.status).toBe(401);
    expect(await db.session.count({ where: { revokedAt: null } })).toBe(0);
  });

  it('changing the password signs out other devices but keeps the current one', async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    const phone = cookieOf(await login(app));
    const laptop = cookieOf(await login(app));
    const changed = await request(app)
      .post('/api/v1/auth/password')
      .set('Cookie', laptop)
      .send({ currentPassword: PASSWORD, newPassword: 'naya-password-2027' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(204);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', laptop)).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', phone)).status).toBe(401);
  });

  it("an owner resetting a staff member's password ends that member's sessions", async () => {
    await seedDemo(db);
    const app = buildApp(db);
    const owner = cookieOf(
      await request(app).post('/api/v1/auth/demo-login').send({ phone: DEMO.owner.phone }),
    );
    // Give the staff member a password, log them in with it, then reset it as the owner.
    const staffId = (await db.user.findUniqueOrThrow({ where: { phone: DEMO.staff.phone } })).id;
    const set = await request(app)
      .post(`/api/v1/team/${staffId}/password`)
      .set('Cookie', owner)
      .send({ password: 'staff-pass-2026' });
    expect(set.status, JSON.stringify(set.body)).toBe(204);
    const staff = cookieOf(
      await request(app)
        .post('/api/v1/auth/login')
        .send({ phone: DEMO.staff.phone, password: 'staff-pass-2026' }),
    );
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', staff)).status).toBe(200);
    await request(app)
      .post(`/api/v1/team/${staffId}/password`)
      .set('Cookie', owner)
      .send({ password: 'another-pass-2026' });
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', staff)).status).toBe(401);
  });

  it('a revoked or expired session row is refused even with a valid signature', async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    const cookie = cookieOf(await login(app));
    await db.session.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000), createdAt: new Date(Date.now() - 5000) },
    });
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('over HTTPS the cookie is __Secure- prefixed, Secure, HttpOnly and SameSite=Lax', async () => {
    await passwordBusiness();
    const { createApp } = await import('../../../src/app.js');
    const { pino } = await import('pino');
    const app = createApp({
      logger: pino({ level: 'silent' }),
      db,
      auth: {
        jwtSecret: 'x'.repeat(40),
        demoLoginEnabled: false,
        secureCookies: true,
        sessionTtlSeconds: 3600,
        loginRatePerMinute: 100,
      },
    });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ phone: OWNER_PHONE, password: PASSWORD });
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0] ?? '';
    expect(raw).toMatch(/^__Secure-bb_session=/);
    expect(raw).toMatch(/; Secure/);
    expect(raw).toMatch(/; HttpOnly/);
    expect(raw).toMatch(/; SameSite=Lax/);
    // A plain (unprefixed) cookie is not accepted in secure mode.
    const plain = raw.split(';')[0]!.replace('__Secure-', '');
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', plain)).status).toBe(401);
  });
});

describe('login abuse protection', () => {
  it(`locks the account after ${MAX_FAILED_LOGINS} wrong passwords, even for the right password`, async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    for (let i = 0; i < MAX_FAILED_LOGINS; i++)
      expect((await login(app, 'wrong-password-1')).status).toBe(401);
    const locked = await login(app);
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('RATE_LIMITED');
    // When the lock has passed, the right password works and the counter is reset.
    await db.user.updateMany({ data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await login(app)).status).toBe(200);
    expect(
      (await db.user.findFirstOrThrow({ where: { phone: OWNER_PHONE } })).failedLoginCount,
    ).toBe(0);
  });

  it('a successful login resets the failure count', async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) await login(app, 'wrong-password-1');
    expect((await login(app)).status).toBe(200);
    expect((await login(app, 'wrong-password-1')).status).toBe(401);
    expect((await login(app)).status).toBe(200);
  });

  it('wrong passwords do not reveal whether a phone number has an account', async () => {
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: false });
    const known = await login(app, 'wrong-password-1');
    const unknown = await request(app)
      .post('/api/v1/auth/login')
      .send({ phone: '9000099999', password: 'wrong-password-1' });
    expect(known.status).toBe(unknown.status);
    expect(known.body.error.message).toBe(unknown.body.error.message);
  });
});

describe('passwordless demo login restrictions', () => {
  it('works only for passwordless demo accounts, never for an account with a password', async () => {
    await seedDemo(db);
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: true });
    expect(
      (await request(app).post('/api/v1/auth/demo-login').send({ phone: DEMO.owner.phone })).status,
    ).toBe(200);
    const bypass = await request(app).post('/api/v1/auth/demo-login').send({ phone: OWNER_PHONE });
    expect(bypass.status).toBe(401);
    expect(bypass.headers['set-cookie']).toBeUndefined();
  });

  it('the demo account list never shows users who have a password', async () => {
    await seedDemo(db);
    await passwordBusiness();
    const app = buildApp(db, { demoLoginEnabled: true });
    const accounts = (await request(app).get('/api/v1/auth/demo-accounts')).body.data as {
      phone: string;
    }[];
    expect(accounts.map((a) => a.phone)).toContain(DEMO.owner.phone);
    expect(accounts.map((a) => a.phone)).not.toContain(OWNER_PHONE);
  });

  it('is unavailable when disabled (production)', async () => {
    await seedDemo(db);
    const app = buildApp(db, { demoLoginEnabled: false });
    expect((await request(app).get('/api/v1/auth/demo-accounts')).status).toBe(404);
    expect(
      (await request(app).post('/api/v1/auth/demo-login').send({ phone: DEMO.owner.phone })).status,
    ).toBe(404);
    expect((await request(app).get('/api/v1/auth/config')).body.data).toEqual({ demoLogin: false });
  });
});
