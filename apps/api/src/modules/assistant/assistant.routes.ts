import {
  assistantCancelRequestSchema,
  assistantConfirmRequestSchema,
  assistantSessionRequestSchema,
  SERVER_TOOLS,
} from '@boltabiz/shared';
import { Modality, type LiveConnectConfig } from '@google/genai';
import { Router } from 'express';
import { IST_OFFSET_MS } from '../../lib/http.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { loadSnapshot } from '../voice/voice.service.js';
import { cancelPending, chatTurn, confirmByButton, type ChatDeps } from './chat.service.js';
import type { ChatModel } from './chatModel.js';
import { ConversationStore } from './conversations.js';
import { buildInstructions } from './instructions.js';
import type { LiveTokenMinter } from './live.js';
import { isServerTool, runTool, TOOL_DECLARATIONS } from './tools.js';

export type AssistantDeps = {
  /** The text chat (Wispr Flow): regular Gemini with function calling. Null without a key. */
  chatModel?: ChatModel | null;
  store?: ConversationStore;
  /** Chat messages a user may send per minute. */
  chatPerMinute?: number;
  /** Null when the live assistant is off (GEMINI_LIVE_ENABLED=false) or not configured. */
  minter: LiveTokenMinter | null;
  model: string | null;
  voice: string | null;
  secret: string;
  sessionsPerMinute: number;
};

/** "Saturday 2026-11-28": the business day in India. */
function istToday(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const weekday = ist.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${weekday} ${ist.toISOString().slice(0, 10)}`;
}

export function assistantRouter(db: Db, deps: AssistantDeps): Router {
  const router = Router();
  const enabled = Boolean(deps.minter && deps.model);

  /** Whether the live assistant can be used; never includes secrets. */
  router.get('/config', (_req, res) => {
    res.json({
      data: { enabled, model: enabled ? deps.model : null, tools: [...SERVER_TOOLS] },
    });
  });

  /**
   * Opens a voice session: a single-use Gemini Live token, valid to start for 2 minutes, with
   * this business's instructions and tools locked in. The permanent key never leaves the server.
   */
  router.post(
    '/session',
    rateLimit({
      windowMs: 60_000,
      max: deps.sessionsPerMinute,
      key: (_req, res) => actorOf(res).userId,
    }),
    async (req, res) => {
      if (!enabled || !deps.minter || !deps.model)
        throw new AppError(
          'AI_UNAVAILABLE',
          'The live voice assistant is not enabled on this server',
        );
      const input = parseInput(assistantSessionRequestSchema, req.body ?? {});
      const actor = actorOf(res);
      const [snapshot, business, user] = await Promise.all([
        loadSnapshot(db, actor.businessId),
        db.business.findUniqueOrThrow({ where: { id: actor.businessId }, select: { name: true } }),
        db.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } }),
      ]);
      const config: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        ...(deps.voice && {
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: deps.voice } } },
        }),
        systemInstruction: buildInstructions({
          businessName: business.name,
          userName: user.name,
          role: actor.role,
          today: istToday(),
          lang: input.lang,
          snapshot,
        }),
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        // Captions for both sides of the conversation.
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // The model notices when the user starts and stops speaking, so the user can talk
        // continuously and interrupt a spoken reply.
        realtimeInputConfig: { automaticActivityDetection: { disabled: false } },
        // A dropped connection can continue the same conversation.
        sessionResumption: input.resumeHandle ? { handle: input.resumeHandle } : {},
        // Long conversations keep the most recent context instead of ending.
        contextWindowCompression: { slidingWindow: {} },
      };
      const minted = await deps.minter.create({ model: deps.model, config });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        data: {
          token: minted.token,
          model: deps.model,
          expiresAt: minted.expiresAt,
          startBy: minted.startBy,
        },
      });
    },
  );

  // ───────────── text chat (the owner's words typed by Wispr Flow) ─────────────
  const chat: ChatDeps = {
    model: deps.chatModel ?? null,
    secret: deps.secret,
    store: deps.store ?? new ConversationStore(),
  };
  const perUser = rateLimit({
    windowMs: 60_000,
    max: deps.chatPerMinute ?? 30,
    key: (_req, res) => actorOf(res).userId,
  });

  /** One message: the reply, the single pending question with its chips, or the preview. */
  router.post('/chat', perUser, async (req, res) => {
    res.json({ data: await chatTurn(db, actorOf(res), chat, req.body) });
  });

  /** The Confirm button: records only the current preview of this user's own conversation. */
  router.post('/confirm', perUser, async (req, res) => {
    const input = parseInput(assistantConfirmRequestSchema, req.body);
    res.json({
      data: await confirmByButton(db, actorOf(res), chat, input.conversationId, input.planId),
    });
  });

  router.post('/cancel', (req, res) => {
    const input = parseInput(assistantCancelRequestSchema, req.body);
    res.json({ data: cancelPending(chat, actorOf(res), input.conversationId) });
  });

  /** A tool call from the live model, run as the signed-in user in their business. */
  router.post(
    '/tools/:name',
    rateLimit({ windowMs: 60_000, max: 120, key: (_req, res) => actorOf(res).userId }),
    async (req, res) => {
      const name = String(req.params.name);
      if (!isServerTool(name)) throw new AppError('NOT_FOUND', 'Unknown assistant tool');
      res.json({
        data: await runTool(db, actorOf(res), { secret: deps.secret }, name, req.body ?? {}),
      });
    },
  );

  return router;
}
