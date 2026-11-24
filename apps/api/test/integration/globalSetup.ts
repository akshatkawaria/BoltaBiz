import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { testDatabaseUrl } from './testDb.js';

/** Applies all migrations to the test database before integration tests run. */
export default function setup(): void {
  const url = testDatabaseUrl();
  try {
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: resolve(import.meta.dirname, '../..'),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });
  } catch (error) {
    const output = (error as { stderr?: Buffer; stdout?: Buffer }).stderr?.toString() ?? '';
    throw new Error(
      `Could not migrate the test database. Is PostgreSQL running? Try \`pnpm db:up\`.\n${output}`,
      { cause: error },
    );
  }
}
