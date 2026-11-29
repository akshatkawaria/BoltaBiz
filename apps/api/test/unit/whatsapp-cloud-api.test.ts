import { describe, expect, it, vi } from 'vitest';
import { CloudApiError, createCloudApiClient } from '../../src/modules/whatsapp/cloudApi.js';

const msg = {
  to: '98765 00003',
  recipient: { optedOut: false, consentRecordedAt: '2026-11-01T00:00:00Z' },
  templateName: 'payment_reminder',
  languageCode: 'hi',
  bodyParams: ['Verma Provision Store', '₹2,200', '26 नवंबर 2026'],
};
const configured = (fetch: typeof globalThis.fetch) => ({
  enabled: true,
  phoneNumberId: '1234567890',
  accessToken: 'test-token-not-real',
  apiVersion: 'v99.0',
  fetch,
});

const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e instanceof CloudApiError ? e.code : String(e)),
  );

describe('WhatsApp Cloud API foundation (mocked, disabled by default)', () => {
  it('refuses to send when disabled or not configured, and never calls the network', async () => {
    const fetch = vi.fn();
    expect(await code(createCloudApiClient({ enabled: false, fetch }).sendTemplate(msg))).toBe(
      'DISABLED',
    );
    expect(await code(createCloudApiClient({ enabled: true, fetch }).sendTemplate(msg))).toBe(
      'NOT_CONFIGURED',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('respects opt-out and requires recorded consent and a valid number', async () => {
    const fetch = vi.fn();
    const c = createCloudApiClient(configured(fetch));
    expect(
      await code(c.sendTemplate({ ...msg, recipient: { optedOut: true, consentRecordedAt: 'x' } })),
    ).toBe('OPTED_OUT');
    expect(
      await code(
        c.sendTemplate({ ...msg, recipient: { optedOut: false, consentRecordedAt: null } }),
      ),
    ).toBe('NO_CONSENT');
    expect(await code(c.sendTemplate({ ...msg, to: '12345' }))).toBe('INVALID_PHONE');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('builds the template request and reports only "accepted", never "delivered"', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ messages: [{ id: 'wamid.TEST' }] }), { status: 200 }),
    );
    const r = await createCloudApiClient(configured(fetch)).sendTemplate(msg);
    expect(r).toEqual({ status: 'ACCEPTED', messageId: 'wamid.TEST' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v99.0/1234567890/messages');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-token-not-real',
    );
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: 'whatsapp',
      to: '919876500003',
      type: 'template',
      template: {
        name: 'payment_reminder',
        language: { code: 'hi' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Verma Provision Store' },
              { type: 'text', text: '₹2,200' },
              { type: 'text', text: '26 नवंबर 2026' },
            ],
          },
        ],
      },
    });
  });

  it('surfaces a platform rejection without leaking the token', async () => {
    const fetch = vi.fn(async () => new Response('{"error":{}}', { status: 401 }));
    const err = await createCloudApiClient(configured(fetch as unknown as typeof globalThis.fetch))
      .sendTemplate(msg)
      .catch((e: unknown) => e as CloudApiError);
    expect(err).toBeInstanceOf(CloudApiError);
    expect((err as CloudApiError).code).toBe('REJECTED');
    expect((err as CloudApiError).status).toBe(401);
    expect(String((err as Error).message)).not.toContain('test-token');
  });
});
