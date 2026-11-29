import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, type Agent } from './helpers.js';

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

const draft = (agent: Agent, partyId: string, lang = 'en') =>
  agent.get(`/api/v1/udhaar/whatsapp/draft?partyId=${partyId}&lang=${lang}`);

describe('WhatsApp reminder preparation', () => {
  it('drafts a polite message with business, customer, bill and amount, and a click-to-chat link', async () => {
    // Gupta: opening ₹4,800, ₹3,000 on account → ₹1,800 owed in all.
    const res = await draft(staff, s.ids.parties.gupta);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.blockedReason).toBeNull();
    expect(d.phone).toEqual({ valid: true, display: '+91 98765 00002' });
    expect(d.totalOutstanding).toBe('1800.00');
    expect(d.message).toContain('Namaste Gupta General Store ji');
    expect(d.message).toContain('Annapurna Grain Traders');
    expect(d.message).toContain('₹4,800 is pending on bill #');
    expect(d.message).toContain('(due date not set)'); // never an invented due date
    expect(d.message).toContain('Your total pending amount is ₹1,800.');
    expect(d.link).toBe(`https://wa.me/919876500002?text=${encodeURIComponent(d.message)}`);
    const hi = (await draft(staff, s.ids.parties.gupta, 'hi')).body.data;
    expect(hi.message).toContain('नमस्ते Gupta General Store जी');
  });

  it('records only "prepared" or "WhatsApp opened", never sent or delivered', async () => {
    const d = (await draft(staff, s.ids.parties.gupta)).body.data;
    for (const event of ['PREPARED', 'OPENED'])
      expect(
        (
          await staff
            .post('/api/v1/udhaar/whatsapp/record')
            .send({ partyId: s.ids.parties.gupta, event, message: d.message })
        ).status,
      ).toBe(201);
    expect(
      (
        await staff
          .post('/api/v1/udhaar/whatsapp/record')
          .send({ partyId: s.ids.parties.gupta, event: 'DELIVERED', message: 'x' })
      ).status,
    ).toBe(400);
    const h = await staff.get(`/api/v1/udhaar/reminders/history/${s.ids.parties.gupta}`);
    expect(h.body.data.followUps.map((f: { action: string }) => f.action)).toEqual([
      'WHATSAPP_OPENED',
      'WHATSAPP_PREPARED',
    ]);
    expect(h.body.data.followUps[0]).toMatchObject({ channel: 'WHATSAPP', note: d.message });
  });

  it('blocks parties with nothing due, no or invalid phone; validates the bill', async () => {
    // Verma owes nothing in the seed.
    expect((await draft(staff, s.ids.parties.verma)).body.data).toMatchObject({
      blockedReason: 'NOTHING_DUE',
      link: null,
    });
    await db.party.update({ where: { id: s.ids.parties.gupta }, data: { phone: null } });
    expect((await draft(staff, s.ids.parties.gupta)).body.data).toMatchObject({
      blockedReason: 'NO_PHONE',
      link: null,
    });
    await db.party.update({ where: { id: s.ids.parties.gupta }, data: { phone: '01123456789' } });
    expect((await draft(staff, s.ids.parties.gupta)).body.data.blockedReason).toBe('INVALID_PHONE');
    expect(
      (
        await staff
          .post('/api/v1/udhaar/whatsapp/record')
          .send({ partyId: s.ids.parties.gupta, event: 'OPENED', message: 'hello' })
      ).status,
    ).toBe(400);
    const wrongBill = await staff.get(
      `/api/v1/udhaar/whatsapp/draft?partyId=${s.ids.parties.gupta}&billId=${s.ids.parties.sharma}`,
    );
    expect(wrongBill.status).toBe(400);
  });

  it('respects opt-out: anyone can record it, only the owner can undo it or record consent', async () => {
    const pref = `/api/v1/udhaar/whatsapp/parties/${s.ids.parties.gupta}`;
    const out = await staff.patch(pref).send({ optOut: true, reason: 'Asked on call' });
    expect(out.status).toBe(200);
    expect(out.body.data).toMatchObject({ optedOut: true, optOutReason: 'Asked on call' });
    expect((await draft(staff, s.ids.parties.gupta)).body.data).toMatchObject({
      blockedReason: 'OPTED_OUT',
      message: '',
      link: null,
    });
    expect(
      (
        await staff
          .post('/api/v1/udhaar/whatsapp/record')
          .send({ partyId: s.ids.parties.gupta, event: 'PREPARED', message: 'hello' })
      ).status,
    ).toBe(409);
    expect((await staff.patch(pref).send({ optOut: false })).status).toBe(403);
    expect((await staff.patch(pref).send({ optIn: true })).status).toBe(403);
    expect((await owner.patch(pref).send({ optOut: false })).body.data.optedOut).toBe(false);
    const consent = await owner.patch(pref).send({ optIn: true });
    expect(consent.body.data.consentRecordedAt).toEqual(expect.any(String));
    const detail = await owner.get(`/api/v1/udhaar/parties/${s.ids.parties.gupta}`);
    expect(detail.body.data.party).toMatchObject({ whatsappOptOut: false });
    expect(detail.body.data.party.whatsappOptInAt).toEqual(expect.any(String));
  });

  it('cannot reach another business’s parties', async () => {
    const other = await db.business.create({ data: { name: 'Other' } });
    const p = await db.party.create({
      data: { businessId: other.id, name: 'Elsewhere', type: 'CUSTOMER', phone: '9876543210' },
    });
    expect((await draft(staff, p.id)).status).toBe(404);
    expect(
      (await owner.patch(`/api/v1/udhaar/whatsapp/parties/${p.id}`).send({ optOut: true })).status,
    ).toBe(404);
  });
});
