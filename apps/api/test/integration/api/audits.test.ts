import { aiExtractionSchema, type AiExtraction } from '@boltabiz/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { findBalanceMismatches } from '../../../src/modules/posting/consistency.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createFixtureBusiness } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, previewAndPost, type Agent } from './helpers.js';

// Seeded stock in G1: chana 70 bori (2,800 kg, 40 kg bags), cheeni 35 bori (1,750 kg, 50 kg bags),
// gehun 100 bori (5,000 kg). G2: chana 15 bori, moong 43 bori (30 kg bags), chawal 100 katta.

/** Deterministic stand-in for Gemini so these tests never use API quota. */
class FixtureExtractor implements TransactionExtractor {
  next: unknown = null;
  async extract(): Promise<AiExtraction> {
    return aiExtractionSchema.parse(this.next);
  }
}
const countExtraction = (
  lines: { item: string; quantity: string; unit: string | null; godown?: string | null }[],
) => ({
  intent: 'STOCK_COUNT',
  party: null,
  lines: lines.map((l) => ({
    item: l.item,
    quantity: l.quantity,
    unit: l.unit,
    unitSize: null,
    rate: null,
    rateUnit: null,
    amount: null,
    godown: l.godown ?? null,
    toGodown: null,
  })),
  totalAmount: null,
  payment: { status: 'NOT_MENTIONED', amount: null, mode: null },
  unclear: [],
});

const db = createTestDb();
const extractor = new FixtureExtractor();
const app = buildApp(db, { extractor });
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

const stock = async (item: keyof DemoSeedResult['ids']['items'], godown: 'G1' | 'G2') =>
  (
    await db.stockBalance.findUniqueOrThrow({
      where: { godownId_itemId: { godownId: s.ids.godowns[godown], itemId: s.ids.items[item] } },
    })
  ).quantity.toFixed(3);

async function startAudit(agent: Agent, godown: 'G1' | 'G2') {
  const res = await agent.post('/api/v1/audits').send({ godownId: s.ids.godowns[godown] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

const count = (
  agent: Agent,
  auditId: string,
  lines: {
    item: keyof DemoSeedResult['ids']['items'];
    quantity: string;
    unit: keyof DemoSeedResult['ids']['units'];
  }[],
) =>
  agent.put(`/api/v1/audits/${auditId}/counts`).send({
    lines: lines.map((l) => ({
      itemId: s.ids.items[l.item],
      quantity: l.quantity,
      unitId: s.ids.units[l.unit],
    })),
  });

type View = {
  lines: {
    item: { name: string };
    status: string;
    variance: { base: string; inUnits: { unit: string; quantity: string }[] };
  }[];
};
const line = (view: View, name: string) => view.lines.find((l) => l.item.name === name)!;
const units = (q: { inUnits: { unit: string; quantity: string }[] }) =>
  Object.fromEntries(q.inUnits.map((u) => [u.unit, u.quantity]));

describe('counting', () => {
  it('compares physical counts with records: match, shortage and excess in bori, kg and quintal', async () => {
    const id = await startAudit(staff, 'G1');
    const res = await count(staff, id, [
      { item: 'chana', quantity: '68', unit: 'bori' },
      { item: 'cheeni', quantity: '35', unit: 'bori' },
      { item: 'gehun', quantity: '51', unit: 'quintal' },
    ]);
    expect(res.status).toBe(200);
    const v = res.body.data;
    expect(v.summary).toEqual({ counted: 3, matched: 1, short: 1, excess: 1 });

    const chana = line(v, 'Chana');
    expect(chana.status).toBe('SHORT');
    expect(units(chana.variance)).toEqual({ kg: '-80.000', bori: '-2.000', quintal: '-0.800' });
    expect(line(v, 'Cheeni').status).toBe('MATCH');
    const gehun = line(v, 'Gehun');
    expect(gehun.status).toBe('EXCESS');
    expect(units(gehun.variance)).toEqual({ kg: '100.000', bori: '2.000', quintal: '1.000' });

    // Counting changes nothing until approval.
    expect(await stock('chana', 'G1')).toBe('2800.000');
  });

  it('a recount replaces the earlier count for that product', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [{ item: 'chana', quantity: '68', unit: 'bori' }]);
    const res = await count(staff, id, [{ item: 'chana', quantity: '2760', unit: 'kg' }]);
    expect(res.body.data.lines).toHaveLength(1);
    expect(units(line(res.body.data, 'Chana').variance).bori).toBe('-1.000');
  });

  it('rejects units not set up for the product, bad quantities and foreign products', async () => {
    const id = await startAudit(staff, 'G1');
    const katta = await count(staff, id, [{ item: 'chana', quantity: '5', unit: 'katta' }]);
    expect(katta.status).toBe(400);
    expect(katta.body.error.message).toMatch(/not configured for item "Chana"/);

    for (const quantity of ['-1', 'abc', '1.2345']) {
      expect(
        (await count(staff, id, [{ item: 'chana', quantity, unit: 'bori' }])).status,
        quantity,
      ).toBe(400);
    }
    expect((await count(staff, id, [{ item: 'chana', quantity: '0', unit: 'bori' }])).status).toBe(
      200,
    );

    const other = await createFixtureBusiness(db, 'Other Traders');
    const foreign = await staff
      .put(`/api/v1/audits/${id}/counts`)
      .send({ lines: [{ itemId: other.items.chana, quantity: '1', unitId: s.ids.units.bori }] });
    expect(foreign.status).toBe(400);
  });

  it('allows only one open audit per godown', async () => {
    const id = await startAudit(staff, 'G1');
    const again = await owner.post('/api/v1/audits').send({ godownId: s.ids.godowns.G1 });
    expect(again.status).toBe(409);
    expect(again.body.error.details).toEqual({ auditId: id });
    expect((await owner.post('/api/v1/audits').send({ godownId: s.ids.godowns.G2 })).status).toBe(
      201,
    );
  });
});

describe('approval', () => {
  it('only the owner approves, and every difference needs a reason', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [
      { item: 'chana', quantity: '68', unit: 'bori' },
      { item: 'cheeni', quantity: '35', unit: 'bori' },
      { item: 'gehun', quantity: '102', unit: 'bori' },
    ]);
    expect((await staff.post(`/api/v1/audits/${id}/approve`).send({})).status).toBe(403);

    const noReasons = await owner.post(`/api/v1/audits/${id}/approve`).send({ reasons: [] });
    expect(noReasons.status).toBe(400);
    expect([...noReasons.body.error.details.itemIds].sort()).toEqual(
      [s.ids.items.chana, s.ids.items.gehun].sort(),
    );
    expect(await stock('chana', 'G1')).toBe('2800.000');
  });

  it('posts one auditable adjustment and records before/after without touching history', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [
      { item: 'chana', quantity: '68', unit: 'bori' },
      { item: 'cheeni', quantity: '35', unit: 'bori' },
      { item: 'gehun', quantity: '102', unit: 'bori' },
    ]);
    const movementsBefore = await db.stockMovement.count();

    const res = await owner.post(`/api/v1/audits/${id}/approve`).send({
      reasons: [
        { itemId: s.ids.items.chana, reason: 'Chuhe ne 2 bori kharab ki' },
        { itemId: s.ids.items.gehun, reason: 'Purchase entry galat thi' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const report = res.body.data;
    expect(report.status).toBe('APPROVED');
    expect(report.adjustmentTransaction.voucherNo).toBe(12);

    const chana = report.lines.find((l: { item: { name: string } }) => l.item.name === 'Chana');
    expect(chana.reason).toBe('Chuhe ne 2 bori kharab ki');
    expect(units(chana.balanceBefore)).toMatchObject({ kg: '2800.000', bori: '70.000' });
    expect(units(chana.balanceAfter)).toMatchObject({ kg: '2720.000', bori: '68.000' });
    const cheeni = report.lines.find((l: { item: { name: string } }) => l.item.name === 'Cheeni');
    expect(cheeni.balanceBefore.base).toBe(cheeni.balanceAfter.base);

    expect(await stock('chana', 'G1')).toBe('2720.000');
    expect(await stock('gehun', 'G1')).toBe('5100.000');
    expect(await stock('cheeni', 'G1')).toBe('1750.000');

    // Appended, never rewritten: two new AUDIT_ADJUSTMENT movements, nothing removed.
    expect(await db.stockMovement.count()).toBe(movementsBefore + 2);
    const txn = await owner.get(`/api/v1/transactions/${report.adjustmentTransaction.id}`);
    expect(txn.body.data.type).toBe('STOCK_ADJUSTMENT');
    expect(
      txn.body.data.stockMovements
        .map((m: { type: string; quantityBase: string }) => [m.type, m.quantityBase])
        .sort(),
    ).toEqual([
      ['AUDIT_ADJUSTMENT', '-80.000'],
      ['AUDIT_ADJUSTMENT', '100.000'],
    ]);
    const card = await owner.get(
      `/api/v1/inventory/movements?itemId=${s.ids.items.chana}&godownId=${s.ids.godowns.G1}&limit=1`,
    );
    expect(card.body.data[0]).toMatchObject({ type: 'AUDIT_ADJUSTMENT', quantityBase: '-80.000' });

    expect(await findBalanceMismatches(db, s.businessId)).toEqual({ stock: [], parties: [] });
  });

  it('repeated and concurrent approvals apply the adjustment once', async () => {
    const id = await startAudit(staff, 'G2');
    await count(staff, id, [{ item: 'chana', quantity: '14', unit: 'bori' }]);
    const approve = () =>
      owner
        .post(`/api/v1/audits/${id}/approve`)
        .send({ reasons: [{ itemId: s.ids.items.chana, reason: 'Ek bori phat gayi' }] });

    const results = await Promise.all([approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await approve()).status).toBe(409);

    expect(await db.transaction.count({ where: { type: 'STOCK_ADJUSTMENT' } })).toBe(1);
    expect(await stock('chana', 'G2')).toBe('560.000');
  });

  it('accounts for stock that moved after counting', async () => {
    const id = await startAudit(staff, 'G2');
    await count(staff, id, [{ item: 'moong', quantity: '40', unit: 'bori' }]); // records say 43 → −3 bori
    // 5 bori sold after the count was taken.
    await previewAndPost(owner, '/sales', {
      partyId: s.ids.parties.gupta,
      lines: [
        {
          itemId: s.ids.items.moong,
          godownId: s.ids.godowns.G2,
          quantity: '5',
          unitId: s.ids.units.bori,
          rate: '3150',
        },
      ],
    });
    const view = (await owner.get(`/api/v1/audits/${id}`)).body.data;
    const moong = view.lines[0];
    expect(moong.expectedAtCount.base).toBe('1290.000');
    expect(moong.currentBalance.base).toBe('1140.000');
    expect(units(moong.projectedAfter).bori).toBe('35.000'); // 40 counted − 5 sold

    await owner
      .post(`/api/v1/audits/${id}/approve`)
      .send({ reasons: [{ itemId: s.ids.items.moong, reason: 'Galat ginti pichhli baar' }] });
    expect(await stock('moong', 'G2')).toBe('1050.000');
  });

  it('refuses an adjustment that would make stock negative and leaves the audit open', async () => {
    const id = await startAudit(staff, 'G2');
    await count(staff, id, [{ item: 'chawal', quantity: '10', unit: 'katta' }]); // −90 katta
    await previewAndPost(owner, '/sales', {
      partyId: s.ids.parties.gupta,
      lines: [
        {
          itemId: s.ids.items.chawal,
          godownId: s.ids.godowns.G2,
          quantity: '95',
          unitId: s.ids.units.katta,
          rate: '2100',
        },
      ],
    });
    const res = await owner
      .post(`/api/v1/audits/${id}/approve`)
      .send({ reasons: [{ itemId: s.ids.items.chawal, reason: 'Chori' }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await owner.get(`/api/v1/audits/${id}`)).body.data.status).toBe('DRAFT');
    expect(await db.transaction.count({ where: { type: 'STOCK_ADJUSTMENT' } })).toBe(0);
  });

  it('approves an all-matching audit without posting anything', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [{ item: 'cheeni', quantity: '17.5', unit: 'quintal' }]);
    const res = await owner.post(`/api/v1/audits/${id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'APPROVED', adjustmentTransaction: null });
    expect(await db.transaction.count({ where: { type: 'STOCK_ADJUSTMENT' } })).toBe(0);
  });

  it('freezes the audit after approval and blocks voiding its adjustment', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [{ item: 'chana', quantity: '69', unit: 'bori' }]);
    const report = (
      await owner
        .post(`/api/v1/audits/${id}/approve`)
        .send({ reasons: [{ itemId: s.ids.items.chana, reason: 'Seelan' }] })
    ).body.data;

    expect((await count(staff, id, [{ item: 'chana', quantity: '1', unit: 'bori' }])).status).toBe(
      409,
    );
    expect((await owner.post(`/api/v1/audits/${id}/cancel`).send({ reason: 'oops' })).status).toBe(
      409,
    );
    const voided = await owner
      .post(`/api/v1/transactions/${report.adjustmentTransaction.id}/void`)
      .send({ reason: 'undo' });
    expect(voided.status).toBe(409);
    expect(voided.body.error.message).toMatch(/new stock audit/);
    // A new audit of the same godown can start once the previous one is closed.
    expect((await owner.post('/api/v1/audits').send({ godownId: s.ids.godowns.G1 })).status).toBe(
      201,
    );
  });

  it('only the owner cancels; a cancelled audit changes nothing', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [{ item: 'chana', quantity: '1', unit: 'bori' }]);
    expect(
      (await staff.post(`/api/v1/audits/${id}/cancel`).send({ reason: 'galti se' })).status,
    ).toBe(403);
    const res = await owner
      .post(`/api/v1/audits/${id}/cancel`)
      .send({ reason: 'Galti se shuru kiya' });
    expect(res.body.data).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Galti se shuru kiya',
    });
    expect(await stock('chana', 'G1')).toBe('2800.000');
  });
});

describe('voice counts through the existing Gemini pipeline (fixture extractor)', () => {
  it('uses the audit godown when none is spoken and records the dictated text', async () => {
    const id = await startAudit(staff, 'G1');
    extractor.next = countExtraction([
      { item: 'chana', quantity: '68', unit: 'bori' },
      { item: 'cheeni', quantity: '34', unit: 'bori' },
    ]);
    const text = 'chana 68 bori aur cheeni 34 bori gin liya';
    const voice = await staff
      .post('/api/v1/voice/interpret')
      .send({ text, context: { godownId: s.ids.godowns.G1 } });
    expect(voice.body.data.status).toBe('STOCK_COUNT');
    const counted = voice.body.data.stockCount.map(
      (l: { item: { id: string }; unitId: string; counted: string }) => ({
        itemId: l.item.id,
        unitId: l.unitId,
        quantity: l.counted,
      }),
    );
    const res = await staff
      .put(`/api/v1/audits/${id}/counts`)
      .send({ lines: counted, source: 'VOICE', voiceText: text });
    expect(res.status).toBe(200);
    expect(
      res.body.data.lines.map((l: { source: string; voiceText: string }) => [
        l.source,
        l.voiceText,
      ]),
    ).toEqual([
      ['VOICE', text],
      ['VOICE', text],
    ]);
    expect(units(line(res.body.data, 'Cheeni').variance).bori).toBe('-1.000');
  });

  it('asks instead of guessing when the unit is missing or not set up', async () => {
    extractor.next = countExtraction([{ item: 'chana', quantity: '68', unit: null }]);
    const missing = (
      await staff
        .post('/api/v1/voice/interpret')
        .send({ text: 'chana 68 gin liya', context: { godownId: s.ids.godowns.G1 } })
    ).body.data;
    expect(missing.status).toBe('NEEDS_CLARIFICATION');
    expect(missing.clarifications[0]).toMatchObject({ field: 'unit', reason: 'MISSING' });
    expect(missing.clarifications[0].options.map((o: { label: string }) => o.label).sort()).toEqual(
      ['bori', 'kg', 'quintal'],
    );

    extractor.next = countExtraction([{ item: 'chana', quantity: '5', unit: 'katta' }]);
    const wrong = (
      await staff
        .post('/api/v1/voice/interpret')
        .send({ text: 'chana 5 katta', context: { godownId: s.ids.godowns.G1 } })
    ).body.data;
    // A package not set up for chana: its weight is asked, never another unit guessed.
    expect(wrong.clarifications[0]).toMatchObject({ field: 'unitSize', reason: 'MISSING' });
  });

  it('a spoken godown wins over the screen default', async () => {
    extractor.next = countExtraction([
      { item: 'chana', quantity: '15', unit: 'bori', godown: 'Godown 2' },
    ]);
    const res = (
      await staff
        .post('/api/v1/voice/interpret')
        .send({ text: 'godown 2 chana 15 bori', context: { godownId: s.ids.godowns.G1 } })
    ).body.data;
    expect(res.stockCount[0].godown.code).toBe('G2');
    expect(res.stockCount[0].status).toBe('MATCH');
  });
});

describe('isolation and database guards', () => {
  it('another business cannot see or change an audit', async () => {
    const id = await startAudit(staff, 'G1');
    const other = await createFixtureBusiness(db, 'Other Traders');
    const phone = (await db.user.findUniqueOrThrow({ where: { id: other.owner.userId } })).phone;
    const outsider = await loginAs(app, phone);
    expect((await outsider.get(`/api/v1/audits/${id}`)).status).toBe(404);
    expect(
      (
        await outsider
          .put(`/api/v1/audits/${id}/counts`)
          .send({ lines: [{ itemId: other.items.chana, quantity: '1', unitId: other.units.bori }] })
      ).status,
    ).toBe(404);
    expect((await outsider.post(`/api/v1/audits/${id}/approve`).send({})).status).toBe(404);
    expect(
      (await outsider.post('/api/v1/audits').send({ godownId: s.ids.godowns.G1 })).status,
    ).toBe(400);
  });

  it('the database rejects edits to approved audits, deletions, and a second open audit', async () => {
    const id = await startAudit(staff, 'G1');
    await count(staff, id, [{ item: 'chana', quantity: '70', unit: 'bori' }]);
    await expect(
      db.stockAudit.create({
        data: { businessId: s.businessId, godownId: s.ids.godowns.G1, createdById: s.owner.userId },
      }),
    ).rejects.toThrow();
    await owner.post(`/api/v1/audits/${id}/approve`).send({});

    const lineRow = await db.stockAuditLine.findFirstOrThrow({ where: { auditId: id } });
    await expect(
      db.stockAuditLine.update({ where: { id: lineRow.id }, data: { reason: 'edited later' } }),
    ).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
    await expect(
      db.stockAudit.update({ where: { id }, data: { notes: 'edited later' } }),
    ).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
    await expect(db.stockAudit.delete({ where: { id } })).rejects.toThrow(/BOLTABIZ_IMMUTABLE/);
  });

  it('the database rejects negative counts and inconsistent variances', async () => {
    const id = await startAudit(staff, 'G1');
    const base = {
      businessId: s.businessId,
      auditId: id,
      itemId: s.ids.items.chana,
      countedUnitId: s.ids.units.kg,
      countedById: s.owner.userId,
      countedAt: new Date(),
    };
    await expect(
      db.stockAuditLine.create({
        data: {
          ...base,
          countedQuantity: '-1',
          countedBase: '-1',
          expectedBase: '0',
          varianceBase: '-1',
        },
      }),
    ).rejects.toThrow(/stock_audit_lines_counts_non_negative/);
    await expect(
      db.stockAuditLine.create({
        data: {
          ...base,
          countedQuantity: '1',
          countedBase: '1',
          expectedBase: '0',
          varianceBase: '5',
        },
      }),
    ).rejects.toThrow(/stock_audit_lines_variance_consistent/);
  });
});
