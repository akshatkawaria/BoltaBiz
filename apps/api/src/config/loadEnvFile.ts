import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** Repo root, resolved from this file (works from both src/ and dist/). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

/**
 * Loads the single repo-root .env (shared with Docker Compose) if present.
 * Variables already set in the real environment take precedence.
 */
export function loadRootEnvFile(): void {
  const file = resolve(REPO_ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
