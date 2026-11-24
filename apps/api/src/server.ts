import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { EnvValidationError, parseEnv } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createPrismaClient, isDatabaseUp } from './lib/prisma.js';

// One .env at the repo root (shared with Docker Compose). Real env vars take precedence.
const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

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
const app = createApp({ logger, checkDatabase: () => isDatabaseUp(db) });

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, env: env.NODE_ENV }, 'BoltaBiz API listening');
});

let shuttingDown = false;
function shutdown(signal: string, exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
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
