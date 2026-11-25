import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { INTENTIONAL_ENV } from '../config/loadEnvFile.js';

const API_ROOT = resolve(import.meta.dirname, '../..');

/**
 * Runs the Prisma CLI with the current Node binary. No `pnpm`/`npx` subprocess and no shell,
 * so it behaves the same on Windows (where `pnpm` is a .cmd shim that execFile cannot start)
 * and on macOS/Linux.
 */
export function runPrismaCli(
  args: string[],
  options: { databaseUrl: string; stdio?: 'inherit' | 'pipe' },
): void {
  const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [cli, ...args], {
    cwd: API_ROOT,
    stdio: options.stdio ?? 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: options.databaseUrl,
      // This override is deliberate; the .env loader should not warn about it.
      [INTENTIONAL_ENV]: 'DATABASE_URL',
    },
  });
}
