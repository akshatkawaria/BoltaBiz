import { pino } from 'pino';
import request from 'supertest';
import { expect } from 'vitest';
import { createApp, type AppDeps } from '../../../src/app.js';
import type { Db } from '../../../src/lib/prisma.js';
import type { TransactionExtractor } from '../../../src/modules/voice/extractor.js';

export const TEST_SECRET = 'integration-test-secret-'.padEnd(40, 'x');

export function buildApp(
  db: Db,
  opts: {
    demoLoginEnabled?: boolean;
    loginRatePerMinute?: number;
    extractor?: TransactionExtractor | null;
    voicePerMinute?: number;
    assistant?: AppDeps['assistant'];
  } = {},
) {
  return createApp({
    logger: pino({ level: 'silent' }),
    db,
    extractor: opts.extractor ?? null,
    voicePerMinute: opts.voicePerMinute ?? 10_000,
    ...(opts.assistant && { assistant: opts.assistant }),
    auth: {
      jwtSecret: TEST_SECRET,
      demoLoginEnabled: opts.demoLoginEnabled ?? true,
      secureCookies: false,
      sessionTtlSeconds: 3600,
      loginRatePerMinute: opts.loginRatePerMinute ?? 10_000,
    },
  });
}

export type Agent = ReturnType<typeof request.agent>;

/** A cookie-keeping client logged in as the given seeded phone number. */
export async function loginAs(app: ReturnType<typeof buildApp>, phone: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/demo-login').send({ phone });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

let keyCounter = 0;
export const newKey = () => `test-key-${Date.now()}-${++keyCounter}`;

/** Preview, then confirm exactly what was previewed. */
export async function previewAndPost(agent: Agent, path: string, input: object, key = newKey()) {
  const preview = await agent.post(`/api/v1${path}/preview`).send(input);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.data.canPost, JSON.stringify(preview.body.data.warnings)).toBe(true);
  const posted = await agent
    .post(`/api/v1${path}`)
    .set('Idempotency-Key', key)
    .send(preview.body.data.confirm);
  return { preview, posted, key };
}
