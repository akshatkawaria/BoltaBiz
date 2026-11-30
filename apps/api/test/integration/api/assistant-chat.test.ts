import type { Content } from '@google/genai';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { AppError } from '../../../src/lib/errors.js';
import type { ChatModel, ChatTurn } from '../../../src/modules/assistant/chatModel.js';
import { ConversationStore } from '../../../src/modules/assistant/conversations.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';
import { createBusiness } from '../../../src/seed/business.js';
import { DEMO, seedDemo, type DemoSeedResult } from '../../../src/seed/demoData.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, type Agent } from './helpers.js';

/**
 * The text assistant (Wispr Flow types the owner's words). Gemini is replaced by a scripted
 * model that makes the same function calls a real one would; everything else — the planner,
 * questions, previews and posting — is the real server against the test database.
 */
type Ctx = { contents: Content[]; last: Record<string, unknown> | null };
type Step = (ctx: Ctx) => ChatTurn;

class ScriptedModel implements ChatModel {
  steps: Step[] = [];
  calls: { contents: Content[]; tools: string[] }[] = [];
  gate: Promise<void> | null = null;
  async generate(input: Parameters<ChatModel['generate']>[0]): Promise<ChatTurn> {
    this.calls.push({ contents: input.contents, tools: input.tools.map((t) => t.name ?? '') });
    if (this.gate) await this.gate;
    const step = this.steps.shift();
    if (!step) throw new Error('the script ran out');
    return step({ contents: input.contents, last: lastResponse(input.contents) });
  }
}
function lastResponse(contents: Content[]): Record<string, unknown> | null {
  const parts = contents.at(-1)?.parts ?? [];
  const r = parts.find((p) => p.functionResponse)?.functionResponse?.response;
  return r ?? null;
}
const call =
  (name: string, args: Record<string, unknown>): Step =>
  () => ({
    text: '',
    functionCalls: [{ id: `c-${name}`, name, args }],
    content: { role: 'model', parts: [{ functionCall: { id: `c-${name}`, name, args } }] },
  });
const say =
  (text: string | ((last: Record<string, unknown> | null) => string)): Step =>
  ({ last }) => {
    const t = typeof text === 'string' ? text : text(last);
    return { text: t, functionCalls: [], content: { role: 'model', parts: [{ text: t }] } };
  };
const fail =
  (error: Error): Step =>
  () => {
    throw error;
  };
/** prepare_transactions with the whole plan, then a reply built from the one question/preview. */
const prepareThen = (plan: object, reply?: (last: Record<string, unknown> | null) => string) => [
  call('prepare_transactions', { plan_json: JSON.stringify(plan) }),
  say(reply ?? ((last) => String(last?.sayItLike ?? last?.status))),
];

const db = createTestDb();
let s: DemoSeedResult;
let model: ScriptedModel;
let clock: number;
let store: ConversationStore;
let app: ReturnType<typeof buildApp>;
let owner: Agent;
let staff: Agent;

const extractor: TransactionExtractor = {
  extract: () =>
    Promise.resolve({
      operations: [
        {
          intent: 'PAYMENT_IN',
          party: 'Gupta Traders',
          lines: [],
          totalAmount: null,
          daysAgo: null,
          payment: { status: 'FULL', amount: '1500', mode: 'CASH' },
        },
      ],
      question: 'NONE',
      about: null,
      unclear: [],
    }),
};

beforeEach(async () => {
  await resetAllData(db);
  s = await seedDemo(db);
  model = new ScriptedModel();
  clock = Date.now();
  store = new ConversationStore(30 * 60_000, () => clock);
  app = buildApp(db, {
    extractor,
    assistant: {
      minter: null,
      model: null,
      voice: null,
      sessionsPerMinute: 6,
      chatModel: model,
      store,
    },
  });
  owner = await loginAs(app, DEMO.owner.phone);
  staff = await loginAs(app, DEMO.staff.phone);
});
afterAll(async () => {
  await db.$disconnect();
});

type Reply = {
  conversationId: string;
  reply: string;
  question: { key: string; chips: { id: string; label: string }[] } | null;
  preview: { planId: string; canPost: boolean; kind: string; view: unknown } | null;
  posted: { vouchers: number[]; replayed: boolean } | null;
  error: { code: string; message: string } | null;
  lang: 'hi' | 'en';
};
let conversationId: string | undefined;
async function say_(agent: Agent, text: string, extra: object = {}, status = 200): Promise<Reply> {
  const res = await agent
    .post('/api/v1/assistant/chat')
    .send({ ...(conversationId && { conversationId }), text, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  if (status === 200) conversationId = res.body.data.conversationId;
  return res.body.data;
}
beforeEach(() => {
  conversationId = undefined;
});

const line = (over: object) => ({
  item: 'chawal',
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
const op = (intent: string, party: string | null, lines: object[], payment: object) => ({
  intent,
  party,
  lines,
  totalAmount: null,
  daysAgo: null,
  payment,
});
const plan = (operations: object[]) => ({ operations, question: 'NONE', about: null, unclear: [] });
const CASH = { status: 'FULL', amount: null, mode: 'CASH' };
const NOT_SAID = { status: 'NOT_MENTIONED', amount: null, mode: null };
const HEARD =
  'Suraj naam ke bande se maine aaj 5 bori chawal kharide, 2400 per bori. Paanchon bori Godown 1 mein rakhe hain. Usmein se 3 bori Advik ko beche hain 2600 ke price mein aur 1 bori Akshat ko 3000 mein bechi hai. Dono ne poora payment cash mein kiya hai.';
const suraj = (
  o: { qty?: string; godown?: string | null; size?: string | null; rate?: string } = {},
) => {
  const size = o.size ? { quantity: o.size, unit: 'kg' } : null;
  return plan([
    op(
      'PURCHASE',
      'Suraj',
      [
        line({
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
      [line({ quantity: '3', rate: o.rate ?? '2600', godown: o.godown ?? null, unitSize: size })],
      CASH,
    ),
    op(
      'SALE',
      'Akshat',
      [line({ quantity: '1', rate: '3000', godown: o.godown ?? null, unitSize: size })],
      CASH,
    ),
  ]);
};
async function addChawal(sizes: string[]) {
  const res = await owner.post('/api/v1/items').send({
    name: 'Chawal',
    nameHi: 'चावल',
    baseUnitId: s.ids.units.kg,
    units: sizes.slice(0, 1).map((factor) => ({ unitId: s.ids.units.bori, factor })),
  });
  expect(res.status).toBe(201);
  for (const factor of sizes.slice(1))
    await owner
      .post(`/api/v1/items/${res.body.data.id}/units`)
      .send({ unitId: s.ids.units.bori, factor });
}
const posts = () =>
  db.transaction.count({ where: { party: { name: { in: ['Suraj', 'Advik', 'Akshat'] } } } });
/** The single question the model was shown last. */
const shownQuestion = () => {
  for (const c of [...model.calls].reverse()) {
    const r = lastResponse(c.contents);
    if (r) return r;
  }
  return null;
};

describe('one question at a time, from the server', () => {
  it('asks only the most important question, then the next, until the plan is ready', async () => {
    await addChawal([]);
    model.steps.push(...prepareThen(suraj()));
    const first = await say_(owner, HEARD);
    // Package size before godown; the model was shown ONE question, not a list.
    expect(first.question!.key).toMatch(/^unitSize:/);
    expect(first.reply).toBe('एक बोरी चावल कितने किलो की है?');
    expect(first.lang).toBe('hi');
    expect(shownQuestion()).toMatchObject({ status: 'NEEDS_ONE_ANSWER' });
    expect(typeof shownQuestion()!.question).toBe('string');
    expect(first.preview).toBeNull();

    // "50 kilo": applied by the server; next comes the one combined godown question.
    model.steps.push(
      say('Achha, 50 kilo ki bori. Advik aur Akshat ki sales ek hi godown se hongi ya alag-alag?'),
    );
    const second = await say_(owner, '50 kilo');
    expect(second.question!.key).toMatch(/^godown:MISSING:1\.0\+2\.0/);
    expect(second.question!.chips.map((c) => c.label)).toEqual(['दोनों G1 से', 'दोनों G2 से']);

    // Tapping "Dono G1 se" completes the plan.
    model.steps.push(
      say('Suraj se 5 bori ₹2400, Advik 3 bori ₹2600, Akshat 1 bori ₹3000. Confirm karein?'),
    );
    const chip = second.question!.chips[0]!;
    const third = await say_(owner, chip.label, {
      chip: { questionKey: second.question!.key, optionId: chip.id },
    });
    expect(third.question).toBeNull();
    expect(third.preview).toMatchObject({ canPost: true, kind: 'plan' });
    expect(await posts()).toBe(0);
    // Never the same question twice, and never a confirm tool for the model.
    expect(new Set([first.question!.key, second.question!.key]).size).toBe(2);
    expect(model.calls.every((c) => !c.tools.some((t) => /confirm|cancel|save/.test(t)))).toBe(
      true,
    );
  });

  it('a sale godown the model guessed from the purchase is not used: the user is asked', async () => {
    await addChawal(['50']);
    // A real model did this: the purchase went to Godown 1, so it put both sales there too.
    model.steps.push(...prepareThen(suraj({ godown: 'Godown 1' })));
    const r = await say_(owner, HEARD);
    expect(r.preview).toBeNull();
    expect(r.question!.key).toMatch(/^godown:MISSING:1\.0\+2\.0/);
  });

  it('several answers in one message skip their questions', async () => {
    await addChawal([]);
    model.steps.push(...prepareThen(suraj()));
    await say_(owner, HEARD);
    // "50 kilo ki bori, dono Godown 1 se": the size is applied by the server, the godowns
    // merged by the model — one reply, straight to the preview.
    model.steps.push(
      ...prepareThen(
        suraj({ godown: 'Godown 1', size: '50' }),
        () => 'Sab taiyaar. Confirm karein?',
      ),
    );
    const r = await say_(owner, '50 kilo ki bori, dono Godown 1 se, cash');
    expect(r.question).toBeNull();
    expect(r.preview?.canPost).toBe(true);
  });

  it('package-size chips when several sizes are set up; party chips when a name matches two', async () => {
    await addChawal(['50', '30']);
    model.steps.push(...prepareThen(suraj({ godown: 'Godown 1' })));
    const sizes = await say_(owner, HEARD);
    expect(sizes.question!.chips.map((c) => c.label)).toEqual([
      '50 किलो वाली बोरी',
      '30 किलो वाली बोरी',
    ]);

    conversationId = undefined;
    for (const name of ['Advik Traders', 'Advik Stores'])
      await owner.post('/api/v1/parties').send({ name, type: 'CUSTOMER' });
    const sale = plan([
      op(
        'SALE',
        'Advik',
        [line({ item: 'chana', quantity: '1', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
        CASH,
      ),
    ]);
    model.steps.push(...prepareThen(sale));
    const party = await say_(owner, 'Advik ko 1 bori chana G1 se 2600 cash');
    expect(party.question!.key).toMatch(/^party:AMBIGUOUS/);
    const labels = party.question!.chips.map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(['Advik Traders', 'Advik Stores']));
    const stores = party.question!.chips.find((c) => c.label === 'Advik Stores')!;
    model.steps.push(say('Achha, Advik Stores. Confirm karein?'));
    const done = await say_(owner, 'Advik Stores', {
      chip: { questionKey: party.question!.key, optionId: stores.id },
    });
    expect(done.preview?.canPost).toBe(true);
  });
});

describe('preview and confirmation', () => {
  async function readyPreview() {
    await addChawal(['50']);
    model.steps.push(...prepareThen(suraj({ godown: 'Godown 1' }), () => 'Confirm karein?'));
    const r = await say_(owner, `${HEARD} Dono Godown 1 se.`);
    expect(r.preview?.canPost).toBe(true);
    return r.preview!.planId;
  }
  const confirmButton = (agent: Agent, planId: string, id = conversationId) =>
    agent.post('/api/v1/assistant/confirm').send({ conversationId: id, planId });

  it('a yes with a correction updates the entry (new plan id) instead of recording it', async () => {
    const first = await readyPreview();
    model.steps.push(
      ...prepareThen(
        suraj({ godown: 'Godown 1', rate: '2500' }),
        () => 'Rate 2500 kar diya. Confirm?',
      ),
    );
    const changed = await say_(owner, 'haan, but rate 2500');
    expect(await posts()).toBe(0);
    expect(changed.preview!.planId).not.toBe(first);
    // The old preview can no longer be confirmed.
    expect((await confirmButton(owner, first)).status).toBe(409);
    expect(await posts()).toBe(0);
    // A plain yes records the current one — the backend's own result is shown.
    const calls = model.calls.length;
    const yes = await say_(owner, 'haan record kar do');
    expect(model.calls.length).toBe(calls); // the model is not involved in recording
    expect(yes.posted).toMatchObject({ replayed: false });
    expect(yes.posted!.vouchers).toHaveLength(3);
    expect(yes.reply).toMatch(/^हो गया — 3 एंट्री दर्ज हुई: वाउचर \d+, \d+, \d+।$/);
    expect(await posts()).toBe(3);
  });

  it('a correction mid-flow changes the line, never duplicates it', async () => {
    const first = await readyPreview();
    model.steps.push(
      ...prepareThen(suraj({ godown: 'Godown 1', qty: '6' }), () => '6 bori kar diya.'),
    );
    const six = await say_(owner, 'Actually 5 bori nahi, 6 bori thi');
    expect(six.preview!.planId).not.toBe(first);
    const ops = (six.preview!.view as { operations: { lines: { quantity: string }[] }[] })
      .operations;
    expect(ops).toHaveLength(3);
    expect(ops[0]!.lines.map((l) => l.quantity)).toEqual(['6.000']);
  });

  it('the Confirm button records once; repeats and double taps never record again', async () => {
    const planId = await readyPreview();
    const a = await confirmButton(owner, planId);
    const b = await confirmButton(owner, planId);
    expect(a.status).toBe(200);
    expect(a.body.data.posted).toMatchObject({ replayed: false });
    expect(b.body.data.posted).toMatchObject({ replayed: true });
    expect(await posts()).toBe(3);
    // Saying yes again afterwards records nothing either.
    model.steps.push(say('Ji.'));
    await say_(owner, 'haan');
    expect(await posts()).toBe(3);
  });

  it('cancel in the middle drops the pending entry', async () => {
    const planId = await readyPreview();
    const r = await say_(owner, 'chhodo, rehne do');
    expect(r.preview).toBeNull();
    expect(r.reply).toBe('ठीक है, छोड़ दिया — कुछ भी दर्ज नहीं हुआ।');
    expect((await confirmButton(owner, planId)).status).toBe(409);
    expect(await posts()).toBe(0);
  });

  it('an expired conversation cannot be confirmed or continued', async () => {
    const planId = await readyPreview();
    clock += 31 * 60_000;
    const late = await confirmButton(owner, planId);
    expect(late.status).toBe(410);
    expect(late.body.error.message).toMatch(/start again/);
    await say_(owner, 'haan', {}, 410);
    expect(await posts()).toBe(0);
  });

  it('a conversation belongs to one user in one business', async () => {
    const planId = await readyPreview();
    // Another user of the same business, and the owner of another business, find nothing.
    expect((await confirmButton(staff, planId)).status).toBe(410);
    await createBusiness(db, {
      businessName: 'Lakshmi Grain Store',
      ownerName: 'Lakshmi',
      ownerPhone: '9123456780',
      ownerPassword: 'mandi-se-maal-2026',
    });
    const other = request.agent(app);
    await other
      .post('/api/v1/auth/login')
      .send({ phone: '9123456780', password: 'mandi-se-maal-2026' });
    expect((await confirmButton(other, planId)).status).toBe(410);
    expect(
      (await other.post('/api/v1/assistant/chat').send({ conversationId, text: 'haan' })).status,
    ).toBe(410);
    expect(await posts()).toBe(0);
  });
});

describe('business questions come from the books', () => {
  it('"aur Godown 2 mein?" keeps the product from the earlier question', async () => {
    model.steps.push(call('get_stock', { item: 'chana', godown: 'Godown 1' }));
    model.steps.push(
      say((last) => `Godown 1 mein ${(last!.rows as { stock: string }[])[0]!.stock} chana hai.`),
    );
    const g1 = await say_(owner, 'Godown 1 mein kitna chana hai?');
    expect(g1.reply).toBe('Godown 1 mein 70 bori chana hai.');

    // The follow-up: the model sees the earlier call in the history and keeps "chana".
    model.steps.push(({ contents }) => {
      const earlier = contents
        .flatMap((c) => c.parts ?? [])
        .find((p) => p.functionCall?.name === 'get_stock');
      const item = String(earlier?.functionCall?.args?.item);
      return call('get_stock', { item, godown: 'Godown 2' })({ contents, last: null });
    });
    model.steps.push(
      say((last) => `Godown 2 mein ${(last!.rows as { stock: string }[])[0]!.stock} chana hai.`),
    );
    const g2 = await say_(owner, 'Aur Godown 2 mein?');
    expect(g2.reply).toBe('Godown 2 mein 15 bori chana hai.');
    expect(g2.question).toBeNull();
  });

  it('party balances and sales summaries are the database figures', async () => {
    model.steps.push(call('get_party_balance', { party: 'Sharma Kirana Store' }));
    model.steps.push(say((last) => `Baaki ₹${(last!.rows as { balance: string }[])[0]!.balance}`));
    expect((await say_(owner, 'Sharma Kirana ka kitna baaki hai?')).reply).toBe('Baaki ₹38050.00');
    model.steps.push(call('get_business_summary', { kind: 'SALES', period: 'WEEK' }));
    model.steps.push(say((last) => `Is hafte ki sale ₹${String(last!.total)}`));
    expect((await say_(owner, 'is hafte kitni sale hui?')).reply).toBe(
      'Is hafte ki sale ₹41850.00',
    );
  });
});

describe('when Gemini fails', () => {
  it('rate limit: a friendly message, the question and plan kept; retrying continues', async () => {
    await addChawal([]);
    model.steps.push(...prepareThen(suraj({ godown: 'Godown 1' })));
    const q = await say_(owner, HEARD);
    model.steps.push(fail(new AppError('RATE_LIMITED', 'busy')));
    const busy = await say_(owner, 'aur kuch');
    expect(busy.error).toMatchObject({ code: 'RATE_LIMITED' });
    expect(busy.error!.message).toMatch(/busy|व्यस्त/);
    expect(busy.question?.key).toBe(q.question!.key);
    model.steps.push(say('Ek bori kitne kilo ki hai?'));
    const again = await say_(owner, 'aur kuch');
    expect(again.error).toBeNull();
    expect(again.question?.key).toBe(q.question!.key);
  });

  it('network failure or no AI key: the pending preview is kept and nothing is recorded', async () => {
    await addChawal(['50']);
    model.steps.push(...prepareThen(suraj({ godown: 'Godown 1' }), () => 'Confirm karein?'));
    const ready = await say_(owner, `${HEARD} Dono Godown 1 se.`);
    model.steps.push(fail(new Error('socket hang up')));
    const down = await say_(owner, 'ek minute, rate check karna hai');
    expect(down.error).toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(down.error!.message).toMatch(/बोलकर दर्ज करें/);
    expect(down.preview?.planId).toBe(ready.preview!.planId);
    expect(await posts()).toBe(0);

    const noKey = buildApp(db, {
      assistant: {
        minter: null,
        model: null,
        voice: null,
        sessionsPerMinute: 6,
        chatModel: null,
        store,
      },
    });
    const o = await loginAs(noKey, DEMO.owner.phone);
    const r = await o
      .post('/api/v1/assistant/chat')
      .send({ text: 'Godown 1 mein kitna chana hai?' });
    expect(r.body.data.error.code).toBe('AI_UNAVAILABLE');
    // Without a key the user is told the key is missing, not asked to try again.
    expect(r.body.data.error.message).toMatch(/GEMINI_API_KEY/);
  });
});

describe('input handling', () => {
  it('rejects empty messages, anonymous users and a second message while one is in flight', async () => {
    expect((await owner.post('/api/v1/assistant/chat').send({ text: '   ' })).status).toBe(400);
    expect((await request(app).post('/api/v1/assistant/chat').send({ text: 'hi' })).status).toBe(
      401,
    );
    let open!: () => void;
    model.gate = new Promise((r) => (open = r));
    model.steps.push(say('Ji, bataiye.'));
    const first = owner
      .post('/api/v1/assistant/chat')
      .send({ text: 'namaste' })
      .then((r) => r);
    await new Promise((r) => setTimeout(r, 100));
    open();
    const done = await first;
    expect(done.status).toBe(200);
    // Same conversation, two messages at once: the second waits its turn (409), no double entry.
    model.gate = new Promise((r) => (open = r));
    model.steps.push(say('Ji.'), say('Ji.'));
    const cid = done.body.data.conversationId;
    const a = owner
      .post('/api/v1/assistant/chat')
      .send({ conversationId: cid, text: 'ek' })
      .then((r) => r);
    await new Promise((r) => setTimeout(r, 100));
    const b = await owner.post('/api/v1/assistant/chat').send({ conversationId: cid, text: 'do' });
    open();
    expect(b.status).toBe(409);
    expect((await a).status).toBe(200);
  });

  it('the existing voice command page still works alongside the assistant', async () => {
    const r = await owner
      .post('/api/v1/voice/interpret')
      .send({ text: 'Gupta Traders ne 1500 cash diye' });
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe('READY');
  });
});

describe('the conversation’s language', () => {
  /** What the server told the model about the language in the latest call. */
  const languageNote = () => {
    const parts = model.calls.at(-1)!.contents.flatMap((c) => c.parts ?? []);
    const note = parts.map((p) => p.text ?? '').find((t) => t.startsWith('[STATE]')) ?? '';
    return note.split('\n')[1] ?? '';
  };
  const blank = say(''); // the model said nothing: the server's own words are shown
  const latinWords = /\b(the|which|how|many|godown|entry|recorded|ready|voucher|tap|from|both)\b/i;

  it.each([
    ['आज मैंने सूरज से पाँच बोरी चावल खरीदे।', 'सूरज'],
    ['Aaj maine Suraj se 5 bori chawal kharide.', 'Suraj'],
    ['Suraj se 5 bori rice kharida, 2400 per bori.', 'Suraj'],
  ])('Hindi however it is written (%s) gets Devanagari Hindi', async (text, party) => {
    await addChawal([]);
    model.steps.push(
      ...prepareThen(
        plan([
          op(
            'PURCHASE',
            party,
            [line({ quantity: '5', rate: '2400', rateUnit: 'bori', godown: 'G1' })],
            NOT_SAID,
          ),
        ]),
      ),
    );
    const r = await say_(owner, text);
    expect(r.lang).toBe('hi');
    expect(languageNote()).toMatch(
      /^Conversation language: Hindi\. Reply ONLY in natural, everyday Devanagari Hindi/,
    );
    expect(r.reply).toBe('एक बोरी चावल कितने किलो की है?');
  });

  it('a Hindi transaction stays in Hindi through every question, chip, preview, correction, confirmation and error', async () => {
    await addChawal([]);
    model.steps.push(...prepareThen(suraj(), () => ''));
    const q1 = await say_(owner, HEARD);
    expect([q1.lang, q1.reply]).toEqual(['hi', 'अच्छा। एक बोरी चावल कितने किलो की है?']);
    // A short answer keeps Hindi.
    model.steps.push(blank);
    const q2 = await say_(owner, '50 kilo');
    expect(q2.lang).toBe('hi');
    expect(q2.reply).toBe(
      'अच्छा। Advik और Akshat की बिक्री एक ही गोदाम से होगी या अलग-अलग गोदामों से? गोदाम भी बता दीजिए।',
    );
    expect(q2.question!.chips.map((c) => c.label)).toEqual(['दोनों G1 से', 'दोनों G2 से']);
    // The tapped chip (Devanagari label) keeps Hindi, and gives the preview.
    model.steps.push(blank);
    const chip = q2.question!.chips[0]!;
    const p1 = await say_(owner, chip.label, {
      chip: { questionKey: q2.question!.key, optionId: chip.id },
    });
    expect([p1.lang, p1.reply]).toEqual(['hi', 'सब तैयार है — जाँचकर “पक्का करें” दबाएँ या “हाँ” बोलें।']);
    // English business words do not switch it.
    model.steps.push(
      ...prepareThen(suraj({ godown: 'Godown 1', size: '50', rate: '2500' }), () => ''),
    );
    const p2 = await say_(owner, 'Advik ka rate 2500, payment cash');
    expect(p2.lang).toBe('hi');
    expect(p2.preview!.planId).not.toBe(p1.preview!.planId);
    // An AI failure is explained in Hindi.
    model.steps.push(fail(new AppError('RATE_LIMITED', 'busy')));
    const busy = await say_(owner, 'ek minute');
    expect(busy.error!.message).toBe(
      'AI अभी व्यस्त है — थोड़ी देर में फिर भेजें। आपकी बातचीत और एंट्री सुरक्षित है।',
    );
    // "haan" keeps Hindi and records.
    const done = await say_(owner, 'haan');
    expect(done.lang).toBe('hi');
    expect(done.reply).toMatch(/^हो गया — 3 एंट्री दर्ज हुई: वाउचर \d+, \d+, \d+।$/);
    for (const r of [q1, q2, p1, done]) expect(r.reply).not.toMatch(latinWords);
    expect(languageNote()).toMatch(/Conversation language: Hindi/);
  });

  it('an English conversation stays in English through questions, chips, confirmation and cancel', async () => {
    await addChawal([]);
    const english =
      'I bought 5 bags of rice from Suraj at 2400 per bag and kept them in Godown 1. I sold 3 bags to Advik at 2600 and 1 bag to Akshat at 3000, both paid cash.';
    model.steps.push(...prepareThen(suraj(), () => ''));
    const q1 = await say_(owner, english);
    expect([q1.lang, q1.reply]).toEqual([
      'en',
      'Got it. How many kilograms does one bori of Chawal hold?',
    ]);
    expect(languageNote()).toBe('Conversation language: English. Reply in English only.');
    model.steps.push(blank);
    const q2 = await say_(owner, '50 kilo');
    expect(q2.lang).toBe('en');
    expect(q2.reply).toBe(
      'Got it. Will the sales to Advik and Akshat go from the same godown or different godowns? Which godown?',
    );
    expect(q2.question!.chips.map((c) => c.label)).toEqual(['Both from G1', 'Both from G2']);
    model.steps.push(blank);
    const chip = q2.question!.chips[0]!;
    const p = await say_(owner, chip.label, {
      chip: { questionKey: q2.question!.key, optionId: chip.id },
    });
    expect(p.reply).toBe('Everything is ready — check it, then tap Confirm or say “yes”.');
    // "haan" is a yes, and the conversation stays English.
    const done = await say_(owner, 'haan');
    expect(done.lang).toBe('en');
    expect(done.reply).toMatch(/^Done — 3 entries recorded: voucher \d+, \d+, \d+\.$/);
    // The Confirm button and Cancel reply in the conversation's language too.
    model.steps.push(
      ...prepareThen(
        plan([
          op(
            'SALE',
            'Gupta Traders',
            [line({ item: 'chana', quantity: '1', rate: '2600', rateUnit: 'bori', godown: 'G1' })],
            CASH,
          ),
        ]),
        () => '',
      ),
    );
    const sale = await say_(
      owner,
      'Sold 1 bag of chana to Gupta Traders from G1 at 2600, paid cash',
    );
    const tapped = await owner
      .post('/api/v1/assistant/confirm')
      .send({ conversationId, planId: sale.preview!.planId });
    expect(tapped.body.data.reply).toMatch(/^Done — 1 entry recorded: voucher \d+\.$/);
    const cancelled = await owner.post('/api/v1/assistant/cancel').send({ conversationId });
    expect(cancelled.body.data.reply).toBe('Okay, dropped it — nothing was recorded.');
  });

  it('switches only when asked, or for a whole sentence in the other language', async () => {
    model.steps.push(blank);
    expect((await say_(owner, 'Godown 1 mein kitna chana hai?')).lang).toBe('hi');
    for (const said of ['rice', 'payment cash', 'Godown 2', 'ok']) {
      model.steps.push(blank);
      expect((await say_(owner, said)).lang).toBe('hi');
    }
    model.steps.push(blank);
    const en = await say_(owner, 'English mein baat karo');
    expect([en.lang, en.reply]).toEqual(['en', 'Yes, tell me.']);
    expect(languageNote()).toMatch(/English/);
    model.steps.push(blank);
    const hi = await say_(owner, 'please speak in Hindi');
    expect([hi.lang, hi.reply]).toEqual(['hi', 'जी, बताइए।']);
  });

  it('the app’s display language decides only when the first message does not say', async () => {
    model.steps.push(blank);
    expect((await say_(owner, '50 kilo', { uiLang: 'en' })).lang).toBe('en');
    conversationId = undefined;
    model.steps.push(blank);
    expect((await say_(owner, '50 kilo', { uiLang: 'hi' })).lang).toBe('hi');
    conversationId = undefined;
    model.steps.push(blank);
    // A decisive first message wins over the display language.
    expect((await say_(owner, 'Suraj se 5 bori chawal kharida', { uiLang: 'en' })).lang).toBe('hi');
  });
});
