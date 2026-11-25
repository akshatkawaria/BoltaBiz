import { runPrismaCli } from '../../src/lib/prismaCli.js';
import { testDatabaseUrl } from './testDb.js';

/** Applies all migrations to the test database before integration tests run. */
export default function setup(): void {
  const url = testDatabaseUrl();
  try {
    runPrismaCli(['migrate', 'deploy'], { databaseUrl: url, stdio: 'pipe' });
  } catch (error) {
    const output = (error as { stderr?: Buffer; stdout?: Buffer }).stderr?.toString() ?? '';
    throw new Error(
      `Could not migrate the test database. Is PostgreSQL running? Try \`pnpm db:up\`.\n${output}`,
      { cause: error },
    );
  }
}
