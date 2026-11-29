import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, type Agent } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);
let s: DemoSeedResult;
let owner: Agent;
let staff: Agent;

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
});

afterAll(async () => {
  await db.$disconnect();
});

/** A credit sale to Verma, due today (business-local), so a DUE_TODAY reminder exists now. */
async function dueTodaySale() {
  const today = (await owner.get('/api/v1/udhaar/settings')).body.data.today as string;
  await previewAndPost(owner, '/sales', {
    partyId: s.ids.parties.verma,
    dueDate: today,
    lines: [
      {
        itemId: s.ids.items.chana,
        godownId: s.ids.godowns.G1,
        quantity: '1',
        unitId: s.ids.units.bori,
        rate: '2000',
      },
    ],
  });
  return today;
}

describe('reminders API', () => {
  it('requires a session', async () => {
    expect((await request(app).get('/api/v1/udhaar/reminders')).status).toBe(401);
  });

  it('dashboard shows due-today reminders; staff can log a follow-up; history is kept', async () => {
    const today = await dueTodaySale();
    const d = await staff.get('/api/v1/udhaar/reminders');
    expect(d.status).toBe(200);
    expect(d.body.data.today).toBe(today);
    expect(d.body.data.dueToday).toHaveLength(1);
    const r = d.body.data.dueToday[0];
    expect(r).toMatchObject({
      kind: 'DUE_TODAY',
      party: { name: 'Verma Provision Store' },
      outstandingNow: '2000.00',
    });
    const f = await staff.post('/api/v1/udhaar/reminders/follow-ups').send({
      partyId: s.ids.parties.verma,
      reminderId: r.id,
      action: 'CONTACTED',
      channel: 'CALL',
    });
    expect(f.status).toBe(201);
    expect((await staff.get('/api/v1/udhaar/reminders')).body.data.dueToday).toEqual([]);
    const h = await staff.get(`/api/v1/udhaar/reminders/history/${s.ids.parties.verma}`);
    expect(h.body.data.followUps[0]).toMatchObject({ action: 'CONTACTED', channel: 'CALL' });
    expect(h.body.data.reminders[0]).toMatchObject({ status: 'DONE', resolution: 'Contacted' });
  });

  it('owner-only settings and manual run; invalid input is rejected', async () => {
    expect(
      (await staff.patch('/api/v1/udhaar/reminders/settings').send({ reminderDaysBefore: 1 }))
        .status,
    ).toBe(403);
    const ok = await owner
      .patch('/api/v1/udhaar/reminders/settings')
      .send({ reminderDaysBefore: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.reminderDaysBefore).toBe(1);
    expect((await staff.post('/api/v1/udhaar/reminders/run').send({})).status).toBe(403);
    expect((await owner.post('/api/v1/udhaar/reminders/run').send({})).status).toBe(200);
    expect(
      (
        await staff
          .post('/api/v1/udhaar/reminders/follow-ups')
          .send({ partyId: s.ids.parties.verma, action: 'SENT_WHATSAPP' })
      ).status,
    ).toBe(400);
    expect(
      (await staff.post('/api/v1/udhaar/reminders/not-an-id/snooze').send({ until: '2030-01-01' }))
        .status,
    ).toBeGreaterThanOrEqual(400);
  });
});
