import { ApiClientError } from '../../api/client';
import { get, post } from '../../api/http';

/** The browser side of the assistant API (all calls are the signed-in user's, cookie auth). */
export type ToolResult = {
  forModel: Record<string, unknown>;
  preview?: PendingPreview | null;
};
export type PendingPreview = {
  previewId: string;
  kind: 'plan' | 'transaction';
  canPost: boolean;
  confirm: unknown;
  view: unknown;
  newSizes: unknown;
};
export type PostedResult = {
  replayed: boolean;
  vouchers: number[];
};

export type AssistantApi = {
  config(): Promise<{ enabled: boolean; model: string | null }>;
  session(body: {
    resumeHandle?: string;
    lang: 'hi' | 'en';
  }): Promise<{ token: string; model: string }>;
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** Posts a previewed entry through the normal confirm endpoint, once per preview. */
  confirm(preview: PendingPreview): Promise<PostedResult>;
};

export const assistantApi: AssistantApi = {
  config: () =>
    get<{ enabled: boolean; model: string | null }>('/assistant/config').then((r) => r.data),
  session: (body) =>
    post<{ token: string; model: string }>('/assistant/session', body).then((r) => r.data),
  tool: (name, args) => post<ToolResult>(`/assistant/tools/${name}`, args).then((r) => r.data),
  async confirm(preview) {
    const path = preview.kind === 'plan' ? '/plans' : '/transactions';
    const res = await post<{
      replayed?: boolean;
      transactions?: { voucherNo: number }[];
      transaction?: { voucherNo: number };
    }>(path, preview.confirm, { 'Idempotency-Key': preview.previewId });
    const d = res.data;
    return {
      replayed: Boolean(d.replayed),
      vouchers:
        d.transactions?.map((t) => t.voucherNo) ?? (d.transaction ? [d.transaction.voucherNo] : []),
    };
  },
};

/** A short, safe reason for the model and the screen. */
export function errorText(e: unknown): string {
  if (e instanceof ApiClientError) return `${e.code}: ${e.message}`;
  return 'Something went wrong';
}
