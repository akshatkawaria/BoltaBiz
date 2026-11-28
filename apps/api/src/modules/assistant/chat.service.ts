import {
  aiExtractionSchema,
  aiPlanSchema,
  godownsIn,
  assistantChatRequestSchema,
  idempotencyKeyForPreview,
  isCancellation,
  isExplicitConfirmation,
  TRANSACTION_TYPES,
} from '@boltabiz/shared';
import type { Content, Part } from '@google/genai';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import { IST_OFFSET_MS } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { confirmPlan } from '../plans/plans.service.js';
import { confirmTransaction } from '../transactions/transactions.workflow.js';
import { interpretVoiceCommand, loadSnapshot } from '../voice/voice.service.js';
import type { ChatModel } from './chatModel.js';
import {
  addHeard,
  newId,
  trimHistory,
  type Conversation,
  type ConversationStore,
  type PlanJson,
} from './conversations.js';
import { buildChatInstructions } from './instructions.js';
import { applyAnswer, pickQuestion } from './nextQuestion.js';
import {
  CHAT_TOOL_DECLARATIONS,
  describePreview,
  isServerTool,
  runTool,
  type PreviewView,
} from './tools.js';

export type ChatDeps = { model: ChatModel | null; secret: string; store: ConversationStore };

/** What the screen shows after each message. */
export type ChatReply = {
  conversationId: string;
  reply: string;
  /** The one question being asked, with tap-able answers. */
  question: { key: string; chips: { id: string; label: string }[] } | null;
  /** The entry waiting for confirmation (only this planId can be confirmed). */
  preview: {
    planId: string;
    kind: 'plan' | 'transaction';
    canPost: boolean;
    view: unknown;
  } | null;
  /** Set when this message recorded entries (the backend's own result). */
  posted: { vouchers: number[]; replayed: boolean; newSizes: unknown } | null;
  /** The AI could not answer; the conversation, plan and question are kept — try again. */
  error: { code: string; message: string } | null;
};

const MAX_TOOL_ROUNDS = 5;
const hindiScript = (text: string) => /[ऀ-ॿ]/.test(text);

/** One message from the user: cancel, confirm, an answer, or anything else for the model. */
export async function chatTurn(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  raw: unknown,
): Promise<ChatReply> {
  const input = parseInput(assistantChatRequestSchema, raw);
  const conv = openConversation(deps, actor, input.conversationId);
  if (conv.busy) throw new AppError('CONFLICT', 'Still working on your last message');
  conv.busy = true;
  try {
    return await handle(db, actor, deps, conv, input.text, input.chip);
  } finally {
    conv.busy = false;
    deps.store.touch(conv);
  }
}

function openConversation(deps: ChatDeps, actor: ActorContext, id: string | undefined) {
  if (!id) return deps.store.create(actor.businessId, actor.userId);
  const conv = deps.store.get(actor.businessId, actor.userId, id);
  if (!conv)
    throw new AppError('COMMAND_EXPIRED', 'This conversation has ended. Please start again.');
  return conv;
}

async function handle(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  conv: Conversation,
  text: string,
  chip: { questionKey: string; optionId: string } | undefined,
): Promise<ChatReply> {
  const hindi = hindiScript(text);
  const retry = conv.lastFailed === text;
  if (!retry) addHeard(conv, text);

  // Cancel: drop whatever is pending. Nothing unconfirmed is ever recorded.
  if (!chip && (conv.plan || conv.preview) && isCancellation(text)) {
    clearPending(conv);
    const reply = hindi
      ? 'ठीक है, छोड़ दिया — कुछ भी रिकॉर्ड नहीं हुआ।'
      : 'Theek hai, chhod diya — kuch bhi record nahi hua.';
    remember(conv, text, reply);
    return view(conv, reply);
  }

  // Confirm: only an unconditional yes, only for the current preview.
  if (!chip && conv.preview && !conv.preview.posted && isExplicitConfirmation(text)) {
    const posted = await post(db, actor, deps, conv, conv.preview.planId);
    const reply = postedText(posted.vouchers, posted.replayed, hindi);
    remember(conv, text, reply);
    return { ...view(conv, reply), posted };
  }

  // An answer to the current question (a tapped chip, or words the parsers understand).
  if (conv.plan && conv.question && !retry) {
    const answer =
      chip &&
      chip.questionKey === conv.question.key &&
      conv.question.chips.some((c) => c.id === chip.optionId)
        ? { optionId: chip.optionId }
        : { text };
    const snapshot = await loadSnapshot(db, actor.businessId);
    const updated = applyAnswer(conv.plan, conv.question, answer, snapshot.godowns);
    if (updated) await prepare(db, actor, deps, conv, updated);
  }

  if (!deps.model) return failed(conv, text, 'AI_UNAVAILABLE', hindi);
  const snapshot = await loadSnapshot(db, actor.businessId);
  const [business, user] = await Promise.all([
    db.business.findUniqueOrThrow({ where: { id: actor.businessId }, select: { name: true } }),
    db.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } }),
  ]);
  const systemInstruction = buildChatInstructions({
    businessName: business.name,
    userName: user.name,
    role: actor.role,
    today: istToday(),
    snapshot,
  });

  const userMessage: Content = { role: 'user', parts: [{ text }] };
  const turn: Content[] = [];
  let reply = '';
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const out = await deps.model.generate({
        systemInstruction,
        contents: [
          ...conv.history,
          { role: 'user', parts: [{ text: stateNote(conv) }, { text }] },
          ...turn,
        ],
        tools: CHAT_TOOL_DECLARATIONS,
      });
      turn.push(out.content);
      if (out.functionCalls.length === 0) {
        reply = out.text.trim();
        break;
      }
      const responses: Part[] = [];
      for (const call of out.functionCalls) {
        const response = await runChatTool(db, actor, deps, conv, call.name, call.args, text);
        responses.push({
          functionResponse: { ...(call.id && { id: call.id }), name: call.name, response },
        });
      }
      turn.push({ role: 'user', parts: responses });
    }
  } catch (error) {
    const code =
      error instanceof AppError && error.code === 'RATE_LIMITED'
        ? 'RATE_LIMITED'
        : 'AI_UNAVAILABLE';
    return failed(conv, text, code, hindi);
  }
  conv.lastFailed = null;
  if (!reply) reply = fallbackReply(conv, hindi);
  conv.history = trimHistory([
    ...conv.history,
    userMessage,
    ...turn,
    ...(turn.at(-1)?.role === 'model' ? [] : [{ role: 'model', parts: [{ text: reply }] }]),
  ]);
  return view(conv, reply);
}

/** Runs a tool the model asked for. Errors go back to the model as text, never as figures. */
async function runChatTool(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  conv: Conversation,
  name: string,
  args: Record<string, unknown>,
  text: string,
): Promise<Record<string, unknown>> {
  try {
    if (name === 'prepare_transactions') {
      let plan: unknown;
      try {
        plan = JSON.parse(typeof args.plan_json === 'string' ? args.plan_json : '');
      } catch {
        return { error: 'plan_json is not valid JSON; send the whole plan again.' };
      }
      const snapshot = await loadSnapshot(db, actor.businessId);
      plan = guardSaleSources(plan, conv.plan, text, snapshot.godowns);
      const valid = aiPlanSchema.safeParse(plan);
      const parsed = valid.success ? valid : aiExtractionSchema.safeParse(plan);
      if (!parsed.success)
        return {
          error: `The plan does not match the PLAN FORMAT: ${parsed.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        };
      return await prepare(db, actor, deps, conv, plan as PlanJson);
    }
    if (isServerTool(name) && name !== 'save_package_size')
      return (await runTool(db, actor, { secret: deps.secret }, name, args)).forModel;
    return { error: `Unknown tool ${name}` };
  } catch (error) {
    return { error: error instanceof AppError ? error.message : 'That did not work' };
  }
}

/**
 * Where a sale's goods come from is never guessed: goods bought into Godown 1 in the same
 * message do not mean the sales are from Godown 1. A source godown the model adds to a sale is
 * kept only if the user's message names it as a source ("Godown 1 se", "G2 से", "from G1");
 * otherwise it is cleared and the user is asked (one combined question for several sales).
 */
export function guardSaleSources(
  plan: unknown,
  previous: PlanJson | null,
  text: string,
  godowns: readonly { id: string; code: string; name: string; nameHi?: string | null }[],
): unknown {
  if (!plan || typeof plan !== 'object' || !Array.isArray((plan as PlanJson).operations))
    return plan;
  const named = (mention: unknown) =>
    typeof mention === 'string' ? (godownsIn(mention, godowns)[0]?.godown.id ?? null) : null;
  // Godowns the message names as a source: "<godown> se/से" (before any "mein/में"), or
  // "from <godown>".
  const lower = text.toLowerCase();
  const sources = new Set(
    godownsIn(text, godowns)
      .filter((g) => {
        const near = lower.slice(g.at, g.at + 28);
        const se = near.search(/(?<![\p{L}])(se|sey)(?![\p{L}])|से/u);
        const mein = near.search(/(?<![\p{L}])(mein|me|main|mai)(?![\p{L}])|में/u);
        const from = /from\s*$/.test(lower.slice(Math.max(0, g.at - 6), g.at));
        return (se >= 0 && (mein < 0 || se < mein)) || from;
      })
      .map((g) => g.godown.id),
  );
  const ops = structuredClone((plan as PlanJson).operations) as {
    intent?: unknown;
    lines?: { godown?: unknown }[];
  }[];
  const before = (previous?.operations ?? []) as typeof ops;
  ops.forEach((op, i) => {
    if (op.intent !== 'SALE') return;
    op.lines?.forEach((line, j) => {
      const id = named(line.godown);
      if (!id) return;
      const had = named(before[i]?.lines?.[j]?.godown);
      if (had === id || sources.has(id)) return;
      line.godown = null;
    });
  });
  return { ...(plan as PlanJson), operations: ops };
}

/**
 * Checks and prices the plan with the existing planner, and keeps on the server what is
 * pending: the ONE next question, or a preview with a fresh planId. Returns what the model may
 * see — one question at most, never the list.
 */
async function prepare(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  conv: Conversation,
  plan: PlanJson,
): Promise<Record<string, unknown>> {
  const unchanged = conv.plan !== null && JSON.stringify(conv.plan) === JSON.stringify(plan);
  conv.plan = plan;
  const result = await interpretVoiceCommand(
    db,
    actor,
    { extractor: null, secret: deps.secret },
    { text: conv.heard.length >= 2 ? conv.heard : 'voice command', extraction: plan },
  );

  if (result.status === 'NEEDS_CLARIFICATION') {
    const q = pickQuestion(result.clarifications);
    conv.preview = null;
    conv.question = q;
    if (q && !conv.asked.includes(q.key)) conv.asked.push(q.key);
    return {
      status: 'NEEDS_ONE_ANSWER',
      question: q?.ask ?? null,
      note: 'Acknowledge briefly what you understood, then ask ONLY this one question, in one short sentence in the user’s language.',
    };
  }
  conv.question = null;
  if (result.status === 'READY') {
    const ready = result as { plan?: unknown; preview?: unknown };
    const kind = ready.plan ? 'plan' : 'transaction';
    const v = (ready.plan ?? ready.preview) as PreviewView;
    // Every change gives a new planId; an older one can no longer be confirmed.
    const keep = unchanged && conv.preview && !conv.preview.posted;
    conv.preview = {
      planId: keep ? conv.preview!.planId : newId(),
      kind,
      canPost: v.canPost,
      confirm: v.confirm,
      view: v,
      newSizes: result.newSizes ?? [],
      posted: null,
    };
    return {
      status: 'READY',
      canPost: v.canPost,
      ...describePreview(kind, v),
      note: v.canPost
        ? 'Read back each step briefly (party, quantity, rate, total) and ask the user to confirm. Do not say it is saved.'
        : 'This cannot be recorded as it is: tell the user the problem in one sentence and ask what to change.',
    };
  }
  // A question, a count or something else: nothing is pending to record.
  if (!Array.isArray(plan.operations) || plan.operations.length === 0) conv.plan = null;
  conv.preview = null;
  if (result.status === 'ANSWER') return { status: 'ANSWER', answer: result.answer };
  if (result.status === 'STOCK_COUNT')
    return {
      status: 'STOCK_COUNT',
      counts: result.stockCount,
      note: 'Counts are recorded from the Stock audit page.',
    };
  return { status: 'UNSUPPORTED', message: result.message };
}

/**
 * Records the pending preview — only if `planId` is the current one, in this user's own
 * conversation. The Idempotency-Key is fixed per preview, so a repeated confirmation replays
 * the first posting instead of recording again.
 */
export async function post(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  conv: Conversation,
  planId: string,
): Promise<{ vouchers: number[]; replayed: boolean; newSizes: unknown }> {
  const p = conv.preview;
  if (!p || p.planId !== planId)
    throw new AppError('CONFLICT', 'This preview is out of date — please check the latest one.');
  if (p.posted) return { ...p.posted, replayed: true, newSizes: p.newSizes };
  if (!p.canPost || !p.confirm)
    throw new AppError('VALIDATION_ERROR', 'This entry cannot be recorded as it is.');
  const key = idempotencyKeyForPreview((p.confirm as { previewToken: string }).previewToken);
  let ids: string[];
  let replayed: boolean;
  if (p.kind === 'plan') {
    ({ ids, replayed } = await confirmPlan(db, actor, p.confirm, key, deps.secret));
  } else {
    const r = await confirmTransaction(db, actor, p.confirm, key, deps.secret, TRANSACTION_TYPES);
    ids = [r.id];
    replayed = r.replayed;
  }
  const rows = await db.transaction.findMany({
    where: { businessId: actor.businessId, id: { in: ids } },
    select: { voucherNo: true },
    orderBy: { voucherNo: 'asc' },
  });
  const vouchers = rows.map((r) => r.voucherNo);
  p.posted = { vouchers, replayed };
  conv.plan = null;
  conv.question = null;
  return { vouchers, replayed, newSizes: p.newSizes };
}

/** Confirm by tapping the button on the preview card. */
export async function confirmByButton(
  db: Db,
  actor: ActorContext,
  deps: ChatDeps,
  conversationId: string,
  planId: string,
): Promise<ChatReply> {
  const conv = deps.store.get(actor.businessId, actor.userId, conversationId);
  if (!conv)
    throw new AppError(
      'COMMAND_EXPIRED',
      'This conversation has ended. Nothing was recorded — please start again.',
    );
  if (conv.busy) throw new AppError('CONFLICT', 'Still working on your last message');
  conv.busy = true;
  try {
    const posted = await post(db, actor, deps, conv, planId);
    const reply = postedText(posted.vouchers, posted.replayed, false);
    conv.history = trimHistory([
      ...conv.history,
      { role: 'user', parts: [{ text: '[Confirmed with the button]' }] },
      { role: 'model', parts: [{ text: reply }] },
    ]);
    return { ...view(conv, reply), posted };
  } finally {
    conv.busy = false;
    deps.store.touch(conv);
  }
}

export function cancelPending(
  deps: ChatDeps,
  actor: ActorContext,
  conversationId: string,
): ChatReply {
  const conv = deps.store.get(actor.businessId, actor.userId, conversationId);
  if (!conv)
    throw new AppError('COMMAND_EXPIRED', 'This conversation has ended. Please start again.');
  clearPending(conv);
  const reply = 'Theek hai, chhod diya — kuch bhi record nahi hua.';
  conv.history = trimHistory([
    ...conv.history,
    { role: 'user', parts: [{ text: '[Cancelled]' }] },
    { role: 'model', parts: [{ text: reply }] },
  ]);
  deps.store.touch(conv);
  return view(conv, reply);
}

function clearPending(conv: Conversation) {
  conv.plan = null;
  conv.question = null;
  conv.preview = null;
}

function remember(conv: Conversation, text: string, reply: string) {
  conv.history = trimHistory([
    ...conv.history,
    { role: 'user', parts: [{ text }] },
    { role: 'model', parts: [{ text: reply }] },
  ]);
}

function failed(
  conv: Conversation,
  text: string,
  code: 'RATE_LIMITED' | 'AI_UNAVAILABLE',
  hindi: boolean,
): ChatReply {
  conv.lastFailed = text;
  const message =
    code === 'RATE_LIMITED'
      ? hindi
        ? 'AI अभी व्यस्त है — थोड़ी देर में फिर भेजें। आपकी बातचीत और एंट्री सुरक्षित है।'
        : 'AI abhi busy hai — thodi der mein dobara bhejein. Aapki baatcheet aur entry safe hai.'
      : hindi
        ? 'AI से जवाब नहीं मिला — फिर से भेजें, या बोलकर दर्ज करें वाला पेज इस्तेमाल करें।'
        : 'AI se jawab nahi mila — dobara bhejein, ya Voice Command page use karein.';
  return { ...view(conv, ''), error: { code, message } };
}

function view(conv: Conversation, reply: string): ChatReply {
  const p = conv.preview;
  return {
    conversationId: conv.id,
    reply,
    question: conv.question ? { key: conv.question.key, chips: conv.question.chips } : null,
    preview:
      p && !p.posted ? { planId: p.planId, kind: p.kind, canPost: p.canPost, view: p.view } : null,
    posted: null,
    error: null,
  };
}

function postedText(vouchers: number[], replayed: boolean, hindi: boolean): string {
  const list = vouchers.join(', ');
  if (replayed)
    return hindi
      ? `यह पहले ही रिकॉर्ड हो चुका है (वाउचर ${list})। दोबारा कुछ नहीं जोड़ा।`
      : `Yeh pehle hi record ho chuka hai (voucher ${list}). Dobara kuch nahi joda.`;
  return hindi
    ? `हो गया — ${vouchers.length} एंट्री रिकॉर्ड हुई: वाउचर ${list}।`
    : `Ho gaya — ${vouchers.length} entry record ho gayi: voucher ${list}.`;
}

/** When the model replied with nothing: the pending question or preview, plainly. */
function fallbackReply(conv: Conversation, hindi: boolean): string {
  if (conv.question) return conv.question.ask;
  if (conv.preview)
    return hindi
      ? 'सब तैयार है — जाँचकर Confirm दबाएँ।'
      : 'Sab taiyaar hai — check karke Confirm dabayein.';
  return hindi ? 'जी, बताइए।' : 'Ji, bataiye.';
}

/** What the model must know before reading the user's message. */
function stateNote(conv: Conversation): string {
  const parts = ['[STATE]'];
  parts.push(
    conv.plan ? `Current plan: ${JSON.stringify(conv.plan)}` : 'No entry is being prepared.',
  );
  if (conv.question) parts.push(`Question just asked: ${conv.question.ask}`);
  if (conv.preview && !conv.preview.posted)
    parts.push(
      'A preview is waiting for the user to confirm; a change means calling prepare_transactions with the corrected plan.',
    );
  return parts.join('\n');
}

function istToday(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const weekday = ist.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${weekday} ${ist.toISOString().slice(0, 10)}`;
}
