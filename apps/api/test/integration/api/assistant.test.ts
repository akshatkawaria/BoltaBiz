import { idempotencyKeyForPreview } from '@boltabiz/shared';
import type { LiveConnectConfig } from '@google/genai';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import type { LiveTokenMinter } from '../../../src/modules/assistant/live.js';
import { createBusiness } from '../../../src/seed/business.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, TEST_SECRET, type Agent } from './helpers.js';

/**
 * The live voice assistant's server side: short-lived Live tokens (Gemini Live is mocked — no
 * real API calls in CI) and the tools the model calls, which run through the app's existing
 * services as the signed-in user. Conversations below are scripted tool calls, as the model
 * would make them while talking.
 */
class FakeMinter implements LiveTokenMinter {
  calls: { model: string; config: LiveConnectConfig }[] = [];
  async create(input: { model: string; config: LiveConnectConfig }) {
    this.calls.push(input);
    return { token: `auth_tokens/fake-${this.calls.length}`, expiresAt: 'x', startBy: 'y' };
  }
}

const db = createTestDb();
let s: DemoSeedResult;
let minter: FakeMinter;
let app: ReturnType<typeof buildAppWithAssistant>;
let owner: Agent;
let staff: Agent;

function buildAppWithAssistant(sessionsPerMinute = 6) {
  return buildApp(db, {
    assistant: { minter, model: 'test-live-model', voice: null, sessionsPerMinute },
  });
}

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  minter = new FakeMinter();
  app = buildAppWithAssistant();
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
});
afterAll(async () => {
  await db.$disconnect();
});

const tool = async (agent: Agent, name: string, args: object, status = 200) => {
  const res = await agent.post(`/api/v1/assistant/tools/${name}`).send(args);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};
const prepare = (agent: Agent, plan: object, heard: string) =>
  tool(agent, 'prepare_transactions', { plan_json: JSON.stringify(plan), heard });

const line = (over: object) => ({
  item: null,
  quantity: null,
  unit: 'bori',
  unitSize: null,
  rate: null,
  rateUnit: null,
  amount: null,
  godown: null,
  toGodown: null,
  allocations: null,
  ...over,
});
const op = (
  intent: string,
  party: string | null,
  lines: object[],
  payment: object,
  extra = {},
) => ({
  intent,
  party,
  lines,
  totalAmount: null,
  daysAgo: null,
  payment,
  ...extra,
});
const plan = (operations: object[]) => ({ operations, question: 'NONE', about: null, unclear: [] });
const CASH = { status: 'FULL', amount: null, mode: 'CASH' };
const NOT_SAID = { status: 'NOT_MENTIONED', amount: null, mode: null };

/** Adds "Chawal" with the given bori sizes (first is the default). */
async function addChawal(sizes: string[]) {
  const res = await owner.post('/api/v1/items').send({
    name: 'Chawal',
    nameHi: 'चावल',
    baseUnitId: s.ids.units.kg,
    units: sizes.slice(0, 1).map((factor) => ({ unitId: s.ids.units.bori, factor })),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (const factor of sizes.slice(1))
    await owner
      .post(`/api/v1/items/${res.body.data.id}/units`)
      .send({ unitId: s.ids.units.bori, factor });
  return res.body.data.id as string;
}

/** The user's example, said in Hinglish. */
const HEARD =
  'Suraj naam ke bande se maine aaj 5 bori chawal kharide, 2400 per bori. Paanchon bori Godown 1 mein rakhe hain. Usmein se 3 bori Advik ko beche hain 2600 ke price mein aur 1 bori Akshat ko 3000 mein bechi hai. Dono ne poora payment cash mein kiya hai.';
const suraj = (o: { qty?: string; saleGodown?: string | null; size?: string | null } = {}) => {
  const size = o.size ? { quantity: o.size, unit: 'kg' } : null;
  return plan([
    op(
      'PURCHASE',
      'Suraj',
      [
        line({
          item: 'chawal',
          quantity: o.qty ?? '5',
          rate: '2400',
          rateUnit: 'bori',
          godown: 'Godown 1',
          unitSize: size,
        }),
      ],
      NOT_SAID,
    ),
    op(
      'SALE',
      'Advik',
      [
        line({
          item: 'chawal',
          quantity: '3',
          rate: '2600',
          godown: o.saleGodown ?? null,
          unitSize: size,
        }),
      ],
      CASH,
    ),
    op(
      'SALE',
      'Akshat',
      [
        line({
          item: 'chawal',
          quantity: '1',
          rate: '3000',
          godown: o.saleGodown ?? null,
          unitSize: size,
        }),
      ],
      CASH,
    ),
  ]);
};

describe('live session tokens', () => {
  it('requires a signed-in user and never sends the API key', async () => {
    expect((await request(app).post('/api/v1/assistant/session').send({})).status).toBe(401);
    expect((await request(app).get('/api/v1/assistant/config')).status).toBe(401);
    const res = await owner.post('/api/v1/assistant/session').send({ lang: 'hi' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      token: 'auth_tokens/fake-1',
      model: 'test-live-model',
      expiresAt: 'x',
      startBy: 'y',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/AIza|GEMINI_API_KEY/);
    expect((await owner.get('/api/v1/assistant/config')).body.data).toMatchObject({
      enabled: true,
      model: 'test-live-model',
    });
  });

  it('locks this business’s instructions, tools, captions and resumption into the token', async () => {
    await owner.post('/api/v1/assistant/session').send({ resumeHandle: 'handle-123' });
    const { model, config } = minter.calls[0]!;
    expect(model).toBe('test-live-model');
    expect(config.responseModalities).toEqual(['AUDIO']);
    expect(config.inputAudioTranscription).toEqual({});
    expect(config.outputAudioTranscription).toEqual({});
    expect(config.sessionResumption).toEqual({ handle: 'handle-123' });
    const names = (
      config.tools as { functionDeclarations: { name: string }[] }[]
    )[0]!.functionDeclarations.map((f) => f.name);
    expect(names).toEqual([
      'prepare_transactions',
      'get_stock',
      'get_party_balance',
      'get_business_summary',
      'get_recent_transactions',
      'save_package_size',
      'confirm_transactions',
      'cancel_transactions',
    ]);
    const instructions = config.systemInstruction as string;
    expect(instructions).toContain('Annapurna Grain Traders');
    expect(instructions).toContain('Chana / चना');
    expect(instructions).toContain('1 bori = 40 kg');
    expect(instructions).toContain('Sharma Kirana Store');
    expect(instructions).not.toMatch(/\d+ bori chana in stock|38050/); // no live figures in the prompt
  });

  it('is off when not configured, and rate-limits sessions per user', async () => {
    const off = buildApp(db, {});
    const agent = await loginAs(off, DEMO.owner.phone);
    expect((await agent.get('/api/v1/assistant/config')).body.data.enabled).toBe(false);
    expect((await agent.post('/api/v1/assistant/session').send({})).status).toBe(503);
    app = buildAppWithAssistant(2);
    const o = await loginAs(app, DEMO.owner.phone);
    const statuses = [];
    for (let i = 0; i < 3; i++)
      statuses.push((await o.post('/api/v1/assistant/session').send({})).status);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it('keeps each business to its own catalogue', async () => {
    await createBusiness(db, {
      businessName: 'Lakshmi Grain Store',
      ownerName: 'Lakshmi',
      ownerPhone: '9123456780',
      ownerPassword: 'mandi-se-maal-2026',
    });
    const other = request.agent(app);
    expect(
      (
        await other
          .post('/api/v1/auth/login')
          .send({ phone: '9123456780', password: 'mandi-se-maal-2026' })
      ).status,
    ).toBe(200);
    await other.post('/api/v1/assistant/session').send({});
    const instructions = minter.calls.at(-1)!.config.systemInstruction as string;
    expect(instructions).toContain('Lakshmi Grain Store');
    expect(instructions).not.toMatch(/Annapurna/);
    // Its own business section lists none of the demo business's products, parties or godowns.
    expect(instructions.slice(instructions.indexOf('THIS BUSINESS'))).not.toMatch(
      /Chana|Gupta|Sharma|Mandi Road/,
    );
    // Their tools see only their books.
    const stock = await tool(other, 'get_stock', { item: 'chana' });
    expect(stock.forModel.notFound.item).toBe(true);
    expect(stock.forModel.rows).toEqual([]);
  });
});

describe('tool calls are validated requests', () => {
  it('rejects anonymous calls, unknown tools and bad arguments', async () => {
    expect((await request(app).post('/api/v1/assistant/tools/get_stock').send({})).status).toBe(
      401,
    );
    await tool(owner, 'drop_database', {}, 404);
    await tool(owner, 'confirm_transactions', { previewId: 'x' }, 404); // confirmed in the browser only
    await tool(owner, 'get_business_summary', { kind: 'EVERYTHING' }, 400);
    await tool(owner, 'prepare_transactions', {}, 400);
    await tool(owner, 'prepare_transactions', { plan_json: '{not json' }, 400);
    await tool(
      owner,
      'prepare_transactions',
      { plan_json: JSON.stringify({ operations: 'all' }) },
      400,
    );
    await tool(owner, 'get_recent_transactions', { limit: 500 }, 400);
  });

  it('only the owner may save a package size', async () => {
    await addChawal([]);
    await tool(staff, 'save_package_size', { item: 'chawal', unit: 'bori', kg: '50' }, 403);
    const saved = await tool(owner, 'save_package_size', {
      item: 'chawal',
      unit: 'bori',
      kg: '50',
    });
    expect(saved.forModel).toMatchObject({
      saved: true,
      item: 'Chawal',
      sizes: ['1 bori = 50 kg (default)'],
    });
  });
});

describe('business questions, from the books', () => {
  it('stock in one godown, a follow-up for the other, and both combined', async () => {
    const g1 = await tool(owner, 'get_stock', { item: 'chana', godown: 'Godown 1' });
    expect(g1.forModel.rows).toEqual([
      { godown: 'G1 (Mandi Road Godown)', item: 'Chana', stock: '70 bori', kg: 2800 },
    ]);
    const g2 = await tool(owner, 'get_stock', { item: 'chana', godown: 'Godown 2' });
    expect(g2.forModel.rows[0]).toMatchObject({ stock: '15 bori', kg: 600 });
    const both = await tool(owner, 'get_stock', { item: 'चना', godown: null });
    expect(both.forModel.totals).toEqual([{ item: 'Chana', kg: 3400, stock: '85 bori' }]);
  });

  it('party balances', async () => {
    const one = await tool(owner, 'get_party_balance', { party: 'Sharma Kirana Store' });
    expect(one.forModel.rows).toEqual([
      expect.objectContaining({
        name: 'Sharma Kirana Store',
        balance: '38050.00',
        direction: 'RECEIVABLE',
      }),
    ]);
    const all = await tool(staff, 'get_party_balance', {});
    expect(all.forModel).toMatchObject({ totalReceivable: '49600.00', totalPayable: '117000.00' });
  });

  it('sales and purchase summaries, gross profit, and recent entries', async () => {
    // The last 7 days (India time), so the check does not depend on the hour it runs.
    const week = await tool(owner, 'get_business_summary', { kind: 'SALES', period: 'WEEK' });
    expect(week.forModel).toMatchObject({ entries: 2, total: '41850.00' });
    expect(week.forModel.byProduct).toEqual(
      expect.arrayContaining([{ item: 'Moong Dal', quantity: '2 bori', amount: '6300.00' }]),
    );
    const bought = await tool(owner, 'get_business_summary', {
      kind: 'PURCHASES',
      period: 'WEEK',
      item: 'toor',
    });
    expect(bought.forModel).toMatchObject({
      entries: 1,
      total: '132000.00',
      byProduct: [{ item: 'Toor Dal', quantity: '40 bori' }],
    });
    const profit = await tool(owner, 'get_business_summary', { kind: 'PROFIT', period: 'WEEK' });
    expect(profit.forModel.note).toMatch(/Gross profit/);
    const recent = await tool(owner, 'get_recent_transactions', { type: 'SALE', limit: 2 });
    expect(recent.forModel.entries.map((e: { type: string }) => e.type)).toEqual(['SALE', 'SALE']);
    expect(recent.forModel.entries[1].items[0]).toMatch(/Chana 10 bori/);
  });
});

describe('a spoken multi-step entry, through the existing planner and confirm', () => {
  it('asks ONE godown question for both sales, then previews; confirming twice records once', async () => {
    await addChawal(['50']);
    const first = await prepare(owner, suraj(), HEARD);
    expect(first.forModel.status).toBe('NEEDS_CLARIFICATION');
    expect(first.forModel.questions).toHaveLength(1);
    expect(first.forModel.questions[0]).toMatchObject({ about: 'godown', at: 'step 2, 3' });
    expect(first.forModel.questions[0].fix).toMatch(/same godown or different godowns/);
    expect(first.preview).toBeNull();

    // "Dono Godown 1 se."
    const ready = await prepare(
      owner,
      suraj({ saleGodown: 'Godown 1' }),
      `${HEARD} Dono Godown 1 se.`,
    );
    expect(ready.forModel).toMatchObject({ status: 'READY', canPost: true });
    expect(
      ready.forModel.steps.map(
        (x: { party: string; total: string; lines: { quantity: string }[] }) => [
          x.party,
          x.lines[0]!.quantity,
          x.total,
        ],
      ),
    ).toEqual([
      ['Suraj (new party)', '5 bori', '₹12000.00'],
      ['Advik (new party)', '3 bori', '₹7800.00'],
      ['Akshat (new party)', '1 bori', '₹3000.00'],
    ]);
    expect(ready.forModel.totals).toMatchObject({
      purchases: '12000.00',
      sales: '10800.00',
      costOfGoodsSold: '9600.00',
      grossProfit: '1200.00',
      cashReceived: '10800.00',
    });
    expect(JSON.stringify(ready.forModel)).not.toContain('previewToken');
    const { previewId, confirm, kind } = ready.preview;
    expect(previewId).toBe(idempotencyKeyForPreview(confirm.previewToken));
    expect(kind).toBe('plan');

    // Nothing is saved before the user's yes.
    expect(await db.transaction.count({ where: { party: { name: 'Suraj' } } })).toBe(0);
    const post = () => owner.post('/api/v1/plans').set('Idempotency-Key', previewId).send(confirm);
    const a = await post();
    const b = await post();
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.data.replayed).toBe(true);
    expect(
      await db.transaction.count({
        where: { party: { name: { in: ['Suraj', 'Advik', 'Akshat'] } } },
      }),
    ).toBe(3);
  });

  it('a correction changes the plan instead of adding to it', async () => {
    await addChawal(['50']);
    const six = await prepare(
      owner,
      suraj({ qty: '6', saleGodown: 'Godown 1' }),
      `${HEARD} Actually 5 bori nahi, 6 bori thi.`,
    );
    expect(six.forModel.steps).toHaveLength(3);
    expect(six.forModel.steps[0].lines[0].quantity).toBe('6 bori');
    expect(six.forModel.totals.purchases).toBe('14400.00');
  });

  it('asks the bori weight once when it is not set up; a one-time size is used as said', async () => {
    await addChawal([]);
    const q = await prepare(owner, suraj({ saleGodown: 'Godown 1' }), HEARD);
    expect(q.forModel.questions.map((x: { about: string }) => x.about)).toEqual(['unitSize']);
    expect(q.forModel.questions[0].fix).toMatch(/how many kg one bori of Chawal weighs/);
    const ready = await prepare(
      owner,
      suraj({ saleGodown: 'Godown 1', size: '50' }),
      `${HEARD} 50 kilo.`,
    );
    expect(ready.forModel.status).toBe('READY');
    expect(ready.preview.newSizes).toMatchObject([{ factor: '50' }]);
  });

  it('several sizes set up: asks which; a one-off 40 kg bag overrides without changing the default', async () => {
    const itemId = await addChawal(['50', '30']);
    const q = await prepare(owner, suraj({ saleGodown: 'Godown 1' }), HEARD);
    expect(q.forModel.questions[0]).toMatchObject({
      about: 'unitSize',
      reason: 'AMBIGUOUS',
      options: ['50 kg', '30 kg'],
    });
    const forty = await prepare(
      owner,
      suraj({ saleGodown: 'Godown 1', size: '40' }),
      `${HEARD} is baar 40 kilo ki bori hai`,
    );
    expect(forty.forModel.steps[0].lines[0].kg).toBe('200 kg');
    expect(await db.itemUnit.count({ where: { itemId, factor: 40 } })).toBe(0);
  });

  it('blocks a sale beyond the stock in that godown', async () => {
    await addChawal(['50']);
    const short = await prepare(
      owner,
      plan([
        op(
          'PURCHASE',
          'Suraj',
          [
            line({
              item: 'chawal',
              quantity: '5',
              rate: '2400',
              rateUnit: 'bori',
              godown: 'Godown 1',
            }),
          ],
          NOT_SAID,
        ),
        op(
          'SALE',
          'Advik',
          [line({ item: 'chawal', quantity: '3', rate: '2600', godown: 'Godown 2' })],
          CASH,
        ),
      ]),
      'Suraj se 5 bori chawal 2400 per bori Godown 1 mein. Advik ko 3 bori Godown 2 se 2600',
    );
    expect(short.forModel.canPost).toBe(false);
    expect(short.forModel.problems.join(' ')).toMatch(/Chawal in G2/);
    expect(short.preview).toBeNull();
  });

  it('cash, bank and credit payments; Devanagari and English commands', async () => {
    const bank = await prepare(
      owner,
      plan([
        op('PAYMENT_IN', 'शर्मा किराना स्टोर', [], { status: 'FULL', amount: '5000', mode: 'BANK' }),
      ]),
      'शर्मा किराना स्टोर ने 5000 रुपये चेक से दिए',
    );
    expect(bank.forModel.steps[0]).toMatchObject({
      type: 'PAYMENT_IN',
      party: 'Sharma Kirana Store',
      total: '₹5000.00',
    });
    const credit = await prepare(
      owner,
      plan([
        op(
          'SALE',
          'Gupta Traders',
          [line({ item: 'chana', quantity: '2', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
          { status: 'NONE', amount: null, mode: null },
        ),
      ]),
      'Sold 2 bags of chana to Gupta Traders from G1 at 2600 per bag on credit',
    );
    expect(credit.forModel.steps[0]).toMatchObject({
      total: '₹5200.00',
      paid: null,
      udhaar: '₹5200.00',
    });
  });

  it('an unclear party is asked about, and the answer resolves it', async () => {
    const sale = (party: string) =>
      plan([
        op(
          'SALE',
          party,
          [line({ item: 'chana', quantity: '1', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
          CASH,
        ),
      ]);
    for (const name of ['Advik Traders', 'Advik Stores'])
      await owner.post('/api/v1/parties').send({ name, type: 'CUSTOMER' });
    const q = await prepare(owner, sale('Advik'), 'Advik ko 1 bori chana G1 se 2600 cash');
    expect(q.forModel.questions[0]).toMatchObject({ about: 'party', reason: 'AMBIGUOUS' });
    expect(q.forModel.questions[0].options).toEqual(
      expect.arrayContaining(['Advik Traders', 'Advik Stores']),
    );
    const ok = await prepare(
      owner,
      sale('Advik Stores'),
      'Advik ko 1 bori chana G1 se 2600 cash. Advik Stores.',
    );
    expect(ok.forModel.status).toBe('READY');
  });

  it('staff can prepare entries, but posting still follows their permissions', async () => {
    const r = await prepare(
      staff,
      plan([
        op(
          'SALE',
          'Gupta Traders',
          [line({ item: 'chana', quantity: '1', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
          CASH,
        ),
      ]),
      'Gupta Traders ko 1 bori chana G1 se 2600 cash',
    );
    expect(r.forModel.status).toBe('READY');
    const posted = await staff
      .post('/api/v1/transactions')
      .set('Idempotency-Key', r.preview.previewId)
      .send(r.preview.confirm);
    expect(posted.status).toBe(201);
    // Another user's preview cannot be posted by this one (tokens are bound to user and business).
    const other = await prepare(
      owner,
      plan([
        op(
          'SALE',
          'Gupta Traders',
          [line({ item: 'chana', quantity: '1', rate: '2700', rateUnit: 'bori', godown: 'G1' })],
          CASH,
        ),
      ]),
      'Gupta Traders ko 1 bori chana G1 se 2700 cash',
    );
    const stolen = await staff
      .post('/api/v1/transactions')
      .set('Idempotency-Key', other.preview.previewId)
      .send(other.preview.confirm);
    expect(stolen.status).toBeGreaterThanOrEqual(400);
    expect(TEST_SECRET.length).toBeGreaterThan(30);
  });
});
