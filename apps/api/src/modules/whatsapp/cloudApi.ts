import { normalizeIndianMobile } from '@boltabiz/shared';

/**
 * FOUNDATION ONLY — not wired to any route, scheduler or environment variable, and disabled
 * unless a caller explicitly passes `enabled: true` with credentials. BoltaBiz today only
 * prepares messages for the owner to send with click-to-chat (see docs/WHATSAPP.md).
 *
 * A client for the Meta WhatsApp Business Platform (Cloud API) that can send a pre-approved
 * template message, and refuses unless the recipient gave consent and has not opted out. A
 * successful call means the platform *accepted* the request — not that it was delivered; that
 * would come from status webhooks, which are not implemented.
 */
export type CloudApiConfig = {
  enabled: boolean;
  /** The WhatsApp Business phone number ID (from Meta), not the phone number itself. */
  phoneNumberId?: string;
  /** A system-user access token. Never logged or returned. */
  accessToken?: string;
  /** Graph API version, e.g. "v21.0" — set explicitly to the version you have tested. */
  apiVersion?: string;
  fetch?: typeof fetch;
};

export type TemplateSend = {
  to: string | null;
  recipient: { optedOut: boolean; consentRecordedAt: Date | string | null };
  templateName: string;
  /** Template language code, e.g. "hi" or "en". */
  languageCode: string;
  /** Values for the template body's {{1}}, {{2}}, … in order. */
  bodyParams: string[];
};

export class CloudApiError extends Error {
  constructor(
    readonly code:
      'DISABLED' | 'NOT_CONFIGURED' | 'NO_CONSENT' | 'OPTED_OUT' | 'INVALID_PHONE' | 'REJECTED',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'CloudApiError';
  }
}

export function createCloudApiClient(config: CloudApiConfig) {
  return {
    enabled: config.enabled,
    async sendTemplate(
      msg: TemplateSend,
    ): Promise<{ status: 'ACCEPTED'; messageId: string | null }> {
      if (!config.enabled)
        throw new CloudApiError('DISABLED', 'WhatsApp Cloud API sending is disabled');
      if (!config.phoneNumberId || !config.accessToken || !config.apiVersion)
        throw new CloudApiError('NOT_CONFIGURED', 'WhatsApp Cloud API is not configured');
      if (msg.recipient.optedOut)
        throw new CloudApiError('OPTED_OUT', 'The recipient opted out of WhatsApp messages');
      if (!msg.recipient.consentRecordedAt)
        throw new CloudApiError('NO_CONSENT', 'No recorded consent (opt-in) for this recipient');
      const phone = normalizeIndianMobile(msg.to);
      if (!phone.ok) throw new CloudApiError('INVALID_PHONE', 'Not a valid Indian mobile number');
      if (!/^[a-z0-9_]{1,512}$/.test(msg.templateName))
        throw new CloudApiError('REJECTED', 'Invalid template name');

      const doFetch = config.fetch ?? fetch;
      const res = await doFetch(
        `https://graph.facebook.com/${encodeURIComponent(config.apiVersion)}/${encodeURIComponent(config.phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: phone.waNumber,
            type: 'template',
            template: {
              name: msg.templateName,
              language: { code: msg.languageCode },
              components: [
                {
                  type: 'body',
                  parameters: msg.bodyParams.map((text) => ({ type: 'text', text })),
                },
              ],
            },
          }),
        },
      );
      if (!res.ok)
        throw new CloudApiError('REJECTED', 'The platform rejected the message', res.status);
      const body = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[] };
      return { status: 'ACCEPTED', messageId: body.messages?.[0]?.id ?? null };
    },
  };
}
