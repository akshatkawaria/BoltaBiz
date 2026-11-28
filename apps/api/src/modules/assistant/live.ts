import { GoogleGenAI, type LiveConnectConfig } from '@google/genai';
import { AppError } from '../../lib/errors.js';

/**
 * Mints short-lived, single-use Gemini Live tokens. The permanent GEMINI_API_KEY stays on the
 * server; the browser connects to Gemini Live with the token only, and the model, voice,
 * system instruction, tools and transcription settings are locked into the token here.
 */
export type LiveTokenMinter = {
  create(input: { model: string; config: LiveConnectConfig }): Promise<{
    token: string;
    expiresAt: string;
    startBy: string;
  }>;
};

/** How long a minted token may be used to start a session, and to keep talking. */
export const TOKEN_START_WINDOW_MS = 2 * 60_000;
export const TOKEN_LIFETIME_MS = 30 * 60_000;

export function createLiveTokenMinter(apiKey: string): LiveTokenMinter {
  // Ephemeral tokens are a v1alpha feature of the Gemini Developer API.
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1alpha' } });
  return {
    async create({ model, config }) {
      const now = Date.now();
      const expiresAt = new Date(now + TOKEN_LIFETIME_MS).toISOString();
      const startBy = new Date(now + TOKEN_START_WINDOW_MS).toISOString();
      try {
        const token = await ai.authTokens.create({
          config: {
            uses: 1,
            expireTime: expiresAt,
            newSessionExpireTime: startBy,
            liveConnectConstraints: { model, config },
            // Lock every field set above: the browser cannot change the model's instructions,
            // tools or voice.
            lockAdditionalFields: [],
          },
        });
        if (!token.name) throw new Error('no token');
        return { token: token.name, expiresAt, startBy };
      } catch (cause) {
        const status = (cause as { status?: number }).status;
        if (status === 429)
          throw new AppError('RATE_LIMITED', 'The AI service is busy, try again shortly');
        // Never pass the provider's message through: it could echo request details.
        throw new AppError(
          'AI_UNAVAILABLE',
          'Could not start a voice session; check the server AI configuration',
          undefined,
          undefined,
          { cause },
        );
      }
    },
  };
}
