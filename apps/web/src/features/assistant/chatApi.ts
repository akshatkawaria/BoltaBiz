import { post } from '../../api/http';

/** The assistant chat, as the screen needs it (all calls as the signed-in user). */
export type Chip = { id: string; label: string };
export type ChatReply = {
  conversationId: string;
  reply: string;
  question: { key: string; chips: Chip[] } | null;
  preview: { planId: string; kind: 'plan' | 'transaction'; canPost: boolean; view: unknown } | null;
  posted: { vouchers: number[]; replayed: boolean; newSizes: unknown } | null;
  error: { code: string; message: string } | null;
  /** The conversation's language: replies are in it, and spoken in it. */
  lang: 'hi' | 'en';
};

export const chatApi = {
  send: (body: {
    conversationId?: string;
    text: string;
    /** The app's display language: used only when the first message does not say. */
    uiLang?: 'hi' | 'en';
    chip?: { questionKey: string; optionId: string };
  }) => post<ChatReply>('/assistant/chat', body).then((r) => r.data),
  confirm: (conversationId: string, planId: string) =>
    post<ChatReply>('/assistant/confirm', { conversationId, planId }).then((r) => r.data),
  cancel: (conversationId: string) =>
    post<ChatReply>('/assistant/cancel', { conversationId }).then((r) => r.data),
};
