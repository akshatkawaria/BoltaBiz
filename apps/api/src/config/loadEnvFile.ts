import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Repo root, resolved from this file (works from src/, dist/ and prisma.config.ts). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const ROOT_ENV_FILE = resolve(REPO_ROOT, '.env');

/**
 * Comma-separated variable names a BoltaBiz process sets on purpose for a child process
 * (e.g. DATABASE_URL pointing a migration at the test or demo database). Not warned about.
 */
export const INTENTIONAL_ENV = 'BOLTABIZ_INTENTIONAL_ENV';

export type EnvLoadReport = {
  file: string;
  found: boolean;
  /** The file started with a UTF-8 byte-order mark (e.g. saved by Notepad); it was ignored. */
  hadBom: boolean;
  /** Names taken from .env. */
  loaded: string[];
  /** Names set in .env but overridden by a different value already in the environment. */
  overriddenByEnvironment: string[];
};

/**
 * Loads the single repo-root .env (shared with Docker Compose, Prisma and the API).
 *
 * Variables already present in the real environment win, as on any hosting platform. Because a
 * stale value left in Windows user/system variables or a terminal session would otherwise be
 * used silently, every override is reported by NAME (never by value).
 */
export function loadRootEnvFile(
  options: { file?: string; warn?: ((message: string) => void) | null } = {},
): EnvLoadReport {
  const file = options.file ?? ROOT_ENV_FILE;
  const report: EnvLoadReport = {
    file,
    found: false,
    hadBom: false,
    loaded: [],
    overriddenByEnvironment: [],
  };
  if (!existsSync(file)) return report;
  report.found = true;

  let text = readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    report.hadBom = true;
  }

  const intentional = new Set((process.env[INTENTIONAL_ENV] ?? '').split(',').filter(Boolean));
  for (const [name, value] of Object.entries(parseEnv(text))) {
    const current = process.env[name];
    if (current === undefined) {
      process.env[name] = value;
      report.loaded.push(name);
    } else if (current !== value && value !== '' && !intentional.has(name)) {
      report.overriddenByEnvironment.push(name);
    }
  }

  // eslint-disable-next-line no-console -- configuration warnings must reach the terminal
  const warn = options.warn === undefined ? (m: string) => console.warn(m) : options.warn;
  if (warn && report.overriddenByEnvironment.length > 0) {
    warn(
      `[boltabiz] ${report.overriddenByEnvironment.join(', ')} ${
        report.overriddenByEnvironment.length === 1 ? 'is' : 'are'
      } set in your system or terminal environment and override${
        report.overriddenByEnvironment.length === 1 ? 's' : ''
      } ${file}. ` + 'Remove the stale variable(s) or run `pnpm db:doctor` for details.',
    );
  }
  return report;
}
