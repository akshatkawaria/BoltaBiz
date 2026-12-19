import { createApp } from './app.js';
import { EnvValidationError, parseEnv } from './config/env.js';
import { resolve } from 'node:path';
import { loadRootEnvFile, REPO_ROOT } from './config/loadEnvFile.js';
import { createLogger } from './lib/logger.js';
import { createPrismaClient } from './lib/prisma.js';
import { createGeminiChatModel } from './modules/assistant/chatModel.js';
import { createLiveTokenMinter } from './modules/assistant/live.js';
import { createGeminiExtractor } from './modules/voice/extractor.js';
import { startReminderScheduler } from './modules/reminders/scheduler.js';

loadRootEnvFile();

let env;
try {
  env = parseEnv(process.env);
} catch (error) {
  if (error instanceof EnvValidationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const logger = createLogger(env.LOG_LEVEL);
const db = createPrismaClient(env.DATABASE_URL);
const { demoLoginEnabled } = env;
logger.info(
  { appEnv: env.appEnv, demoLogin: demoLoginEnabled, secureCookies: env.secureCookies },
  'Environment',
);
if (demoLoginEnabled && env.NODE_ENV === 'production') {
  logger.warn('Demo mode: passwordless demo login is on. Never use this for real business data.');
}
const extractor = env.GEMINI_API_KEY
  ? createGeminiExtractor({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      fallbackModels: env.GEMINI_FALLBACK_MODELS,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      totalTimeoutMs: env.GEMINI_TOTAL_TIMEOUT_MS,
    })
  : null;
// Never log the key itself.
logger.info(
  {
    aiConfigured: Boolean(extractor),
    model: env.GEMINI_MODEL,
    fallbacks: env.GEMINI_FALLBACK_MODELS,
  },
  'AI extraction',
);
// The live voice assistant mints short-lived Gemini Live tokens; the key stays here.
const liveEnabled = env.GEMINI_LIVE_ENABLED && Boolean(env.GEMINI_API_KEY && env.GEMINI_LIVE_MODEL);
logger.info(
  { liveAssistant: liveEnabled, liveModel: liveEnabled ? env.GEMINI_LIVE_MODEL : null },
  'Live assistant',
);
// `--serve-web` (pnpm demo:start): also serve the built web app on the same port.
const webDistDir = process.argv.includes('--serve-web')
  ? resolve(REPO_ROOT, 'apps/web/dist')
  : undefined;
const app = createApp({
  logger,
  db,
  webDistDir,
  trustProxy: env.TRUST_PROXY,
  aiModel: env.GEMINI_MODEL,
  appEnv: env.appEnv,
  extractor,
  voicePerMinute: env.VOICE_REQUESTS_PER_MINUTE,
  assistant: {
    minter: liveEnabled && env.GEMINI_API_KEY ? createLiveTokenMinter(env.GEMINI_API_KEY) : null,
    model: liveEnabled ? (env.GEMINI_LIVE_MODEL ?? null) : null,
    voice: env.GEMINI_LIVE_VOICE ?? null,
    sessionsPerMinute: env.ASSISTANT_SESSIONS_PER_MINUTE,
    // The text assistant (Wispr Flow): regular Gemini chat on the same model and fallbacks.
    chatModel: env.GEMINI_API_KEY
      ? createGeminiChatModel({
          apiKey: env.GEMINI_API_KEY,
          model: env.GEMINI_MODEL,
          fallbackModels: env.GEMINI_FALLBACK_MODELS,
          timeoutMs: env.GEMINI_TIMEOUT_MS,
        })
      : null,
  },
  auth: {
    jwtSecret: env.JWT_SECRET,
    demoLoginEnabled,
    secureCookies: env.secureCookies,
    sessionTtlSeconds: env.SESSION_TTL_HOURS * 3600,
    loginRatePerMinute: 20,
  },
});

const server = app.listen(env.API_PORT, () => {
  logger.info(
    { port: env.API_PORT, env: env.NODE_ENV, servingWeb: Boolean(webDistDir) },
    webDistDir ? `BoltaBiz running at http://localhost:${env.API_PORT}` : 'BoltaBiz API listening',
  );
});

// Internal udhaar reminders: once per business-local day, retried on failure; restart-safe.
const reminderScheduler = env.REMINDER_SCHEDULER_ENABLED
  ? startReminderScheduler(db, logger)
  : null;
logger.info({ enabled: Boolean(reminderScheduler) }, 'Reminder scheduler');

let shuttingDown = false;
function shutdown(signal: string, exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  reminderScheduler?.stop();
  // Stop waiting after 10s if open connections don't drain.
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(() => {
    void db.$disconnect().finally(() => process.exit(exitCode));
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection', 1);
});
