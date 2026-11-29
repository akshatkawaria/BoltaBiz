import type { ConversationLanguage } from '@boltabiz/shared';
import type { Content } from '@google/genai';
import { randomBytes } from 'node:crypto';

/**
 * Open assistant conversations, in memory. Each belongs to one signed-in user in one
 * business: a conversation id from anyone else finds nothing. Idle conversations expire after
 * 30 minutes; a server restart (or another server instance) also loses them — the user then
 * starts again, and nothing unconfirmed is ever posted (see docs/ASSISTANT.md).
 */

export type PlanJson = { operations: unknown[]; [key: string]: unknown };

/** The one question being asked now, with the answers that can be tapped. */
export type PendingQuestion = {
  key: string;
  field: string;
  reason: string;
  operationIndex: number;
  lineIndex: number | null;
  appliesTo: { operationIndex: number; lineIndex: number; party?: string | null }[] | null;
  params: Record<string, string>;
  options: { id: string; label: string }[];
  /** For the model: what to ask, and how the plan changes with the answer (English spec). */
  ask: string;
  /** The question as the user hears it, in each language. */
  say: Record<ConversationLanguage, string>;
  /** Tap-able answers; the same ids in both languages, labels in each. */
  chips: Record<ConversationLanguage, { id: string; label: string }[]>;
};

/** A previewed, not yet recorded entry. `planId` changes with every change to the plan. */
export type PendingPreview = {
  planId: string;
  kind: 'plan' | 'transaction';
  canPost: boolean;
  confirm: unknown;
  view: unknown;
  newSizes: unknown;
  /** Set once posted: a repeated confirmation returns this instead of posting again. */
  posted: { vouchers: number[]; replayed: boolean } | null;
};

export type Conversation = {
  id: string;
  userId: string;
  businessId: string;
  touchedAt: number;
  /** Gemini chat history (bounded). */
  history: Content[];
  /** The user's own words in this conversation (bounded), to cross-check names and numbers. */
  heard: string;
  /** The current transaction plan, in the extraction format; null when nothing is pending. */
  plan: PlanJson | null;
  question: PendingQuestion | null;
  /** Questions already asked: never asked again once answered. */
  asked: string[];
  preview: PendingPreview | null;
  /** A message is being handled: a second one waits (no double sends). */
  busy: boolean;
  /** The conversation's language: set by the first decisive message, kept for the whole talk. */
  lang: ConversationLanguage | null;
  /** The message the AI failed on: sending it again retries without re-applying answers. */
  lastFailed: string | null;
};

export const CONVERSATION_TTL_MS = 30 * 60_000;
const MAX_CONVERSATIONS = 2000;
const MAX_HISTORY = 40;
const MAX_HEARD = 2000;

export const newId = () => randomBytes(12).toString('base64url');

export class ConversationStore {
  private readonly all = new Map<string, Conversation>();
  constructor(
    private readonly ttlMs = CONVERSATION_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  private key(businessId: string, userId: string, id: string) {
    return `${businessId}:${userId}:${id}`;
  }

  /** This user's conversation in this business, or null if unknown or expired. */
  get(businessId: string, userId: string, id: string): Conversation | null {
    const key = this.key(businessId, userId, id);
    const c = this.all.get(key);
    if (!c) return null;
    if (this.now() - c.touchedAt > this.ttlMs) {
      this.all.delete(key);
      return null;
    }
    return c;
  }

  create(businessId: string, userId: string): Conversation {
    this.sweep();
    const c: Conversation = {
      id: newId(),
      userId,
      businessId,
      touchedAt: this.now(),
      history: [],
      heard: '',
      plan: null,
      question: null,
      asked: [],
      preview: null,
      busy: false,
      lang: null,
      lastFailed: null,
    };
    this.all.set(this.key(businessId, userId, c.id), c);
    return c;
  }

  touch(c: Conversation) {
    c.touchedAt = this.now();
  }

  private sweep() {
    const t = this.now();
    for (const [k, c] of this.all) if (t - c.touchedAt > this.ttlMs) this.all.delete(k);
    // Bounded memory: the oldest go first.
    while (this.all.size >= MAX_CONVERSATIONS) this.all.delete(this.all.keys().next().value!);
  }
}

/** Keeps the history short, cutting only at the start of a user message. */
export function trimHistory(history: Content[]): Content[] {
  if (history.length <= MAX_HISTORY) return history;
  let start = history.length - MAX_HISTORY;
  while (start < history.length && !isUserText(history[start]!)) start++;
  return history.slice(start);
}
const isUserText = (c: Content) => c.role === 'user' && Boolean(c.parts?.some((p) => 'text' in p));

export function addHeard(c: Conversation, text: string) {
  c.heard = `${c.heard} ${text}`.trim().slice(-MAX_HEARD);
}
