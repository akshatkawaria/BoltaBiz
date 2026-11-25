/* eslint-disable no-console -- CLI script: printing a diagnosis is its job. */
// `pnpm db:doctor` — explains exactly which database (and Gemini key) BoltaBiz will use.
//   pnpm db:doctor               database + configuration checks (no secrets printed)
//   pnpm db:doctor --check-ai    also asks Google whether GEMINI_API_KEY is valid
//                                (one model-list request; does not use generation quota)
import { execFileSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  classifyConnectionError,
  classifyServer,
  describeDatabaseUrl,
  isNativePostgresProcess,
  parseNetstatListeners,
  parseTasklistName,
  withHost,
  type ServerKind,
} from '../src/config/dbDiagnostics.js';
import { loadRootEnvFile } from '../src/config/loadEnvFile.js';
import { createPrismaClient } from '../src/lib/prisma.js';

const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => console.log(`  ✘ ${m}`);
const info = (m: string) => console.log(`    ${m}`);
const fixes: string[] = [];
const isWindows = process.platform === 'win32';

console.log('\nBoltaBiz doctor\n');

// ── 1. Configuration file ─────────────────────────────────────────────
console.log('Configuration (.env)');
const env = loadRootEnvFile({ warn: null });
if (env.found) ok(`loaded ${env.file}`);
else {
  bad(`no .env at ${env.file}`);
  fixes.push('Create it: Copy-Item .env.example .env   (macOS/Linux: cp .env.example .env)');
}
if (env.hadBom) info('the file starts with a byte-order mark (Notepad); BoltaBiz ignores it');
if (env.overriddenByEnvironment.length > 0) {
  bad(`overridden by your system/terminal environment: ${env.overriddenByEnvironment.join(', ')}`);
  for (const name of env.overriddenByEnvironment) {
    fixes.push(
      isWindows
        ? `Remove the stale ${name}: [Environment]::SetEnvironmentVariable('${name}', $null, 'User'); ` +
            `[Environment]::SetEnvironmentVariable('${name}', $null, 'Machine') (Administrator); ` +
            `Remove-Item Env:${name}; then open a NEW terminal`
        : `Remove the stale ${name}: unset ${name} (and remove it from your shell profile)`,
    );
  }
} else ok('no variable from .env is overridden by the environment');

// ── 2. Database ───────────────────────────────────────────────────────
console.log('\nDatabase (the exact URL Prisma and the API use)');
const url = process.env.DATABASE_URL;
let databaseOk = false;
if (!url) {
  bad('DATABASE_URL is not set');
  fixes.push('Set DATABASE_URL in the root .env (see .env.example)');
} else {
  const d = describeDatabaseUrl(url);
  const source = env.overriddenByEnvironment.includes('DATABASE_URL')
    ? 'system/terminal environment'
    : '.env';
  info(
    `user ${d.user} · host ${d.host} · port ${d.port} · database ${d.database} · password ${d.passwordSet ? `set (${d.passwordLength} chars)` : 'EMPTY'} · from ${source}`,
  );

  const composeUser = process.env.POSTGRES_USER ?? 'boltabiz';
  const composePassword = process.env.POSTGRES_PASSWORD ?? 'boltabiz';
  const composePort = Number(process.env.POSTGRES_PORT ?? 5432);
  const urlPassword = decodeURIComponent(new URL(url).password);
  if (d.user !== composeUser)
    bad(`DATABASE_URL user "${d.user}" differs from POSTGRES_USER "${composeUser}" used by Docker`);
  if (urlPassword !== composePassword)
    bad('DATABASE_URL password differs from POSTGRES_PASSWORD used by Docker (values not shown)');
  if (d.port !== composePort && ['localhost', '127.0.0.1', '::1'].includes(d.host)) {
    bad(
      `DATABASE_URL port ${d.port} differs from POSTGRES_PORT ${composePort} published by Docker`,
    );
  }

  const addresses = isIP(d.host)
    ? [d.host]
    : (await lookup(d.host, { all: true, verbatim: true }).catch(() => [])).map((a) => a.address);
  if (!isIP(d.host))
    info(`"${d.host}" resolves to: ${addresses.join(', ') || '(nothing)'} (tried in this order)`);

  const results: { address: string; outcome: string; kind?: ServerKind; user?: string }[] = [];
  for (const address of addresses) {
    const db = createPrismaClient(withHost(url, address));
    try {
      const rows = await Promise.race([
        db.$queryRaw<{ v: string; u: string }[]>`SELECT version() AS v, current_user AS u`,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), 8000)),
      ]);
      const kind = classifyServer(rows[0]!.v);
      results.push({ address, outcome: 'ok', kind, user: rows[0]!.u });
      (kind === 'windows-native' ? bad : ok)(
        `${address}:${d.port} → logged in as ${rows[0]!.u} on ${kind === 'docker-linux' ? 'the Docker PostgreSQL (Linux)' : kind === 'windows-native' ? 'a PostgreSQL INSTALLED ON WINDOWS, not Docker' : 'an unrecognised PostgreSQL'}`,
      );
    } catch (error) {
      const outcome = classifyConnectionError(error);
      results.push({ address, outcome });
      bad(
        `${address}:${d.port} → ${outcome === 'auth-failed' ? 'password authentication FAILED' : outcome === 'unreachable' ? 'nothing reachable' : 'error'}`,
      );
    } finally {
      await db.$disconnect().catch(() => undefined);
    }
  }

  // Who is listening on the port (Windows): a postgres.exe means a native installation.
  let nativeListener = false;
  if (isWindows) {
    try {
      const pids = parseNetstatListeners(
        execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }),
        d.port,
      );
      const names = pids.map((pid) => {
        const name =
          parseTasklistName(
            execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
              encoding: 'utf8',
            }),
          ) ?? '?';
        if (isNativePostgresProcess(name)) nativeListener = true;
        return `${name} (PID ${pid})`;
      });
      info(`listening on port ${d.port}: ${names.join(', ') || 'nobody'}`);
    } catch {
      info('could not list listening processes');
    }
  }
  try {
    const ports = execFileSync('docker', ['port', 'boltabiz-postgres', '5432'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    info(`Docker container boltabiz-postgres publishes: ${ports.replace(/\s+/g, ', ')}`);
  } catch {
    info('Docker container boltabiz-postgres is not running (start it with: pnpm db:up)');
  }

  const first = results[0];
  databaseOk = first?.outcome === 'ok' && first.kind !== 'windows-native';
  if (databaseOk) ok('Prisma and the API will reach the Docker database with these credentials');
  else if (results.some((r) => r.kind === 'windows-native') || nativeListener) {
    fixes.push(
      `A PostgreSQL installed on Windows is answering on port ${d.port}. Either stop it ` +
        '(Get-Service postgresql* | Stop-Service; Set-Service <name> -StartupType Manual, as Administrator), ' +
        'or move Docker to another port: set POSTGRES_PORT=5433 in .env, change the port in DATABASE_URL and TEST_DATABASE_URL to 5433, then pnpm db:up',
    );
  } else if (results.some((r) => r.outcome === 'ok') && first?.outcome !== 'ok') {
    fixes.push(
      `"${d.host}" reaches a different server first. Use 127.0.0.1 instead of ${d.host} in DATABASE_URL and TEST_DATABASE_URL`,
    );
  } else if (results.every((r) => r.outcome === 'unreachable')) {
    fixes.push('Start the database: pnpm db:up (Docker Desktop must be running)');
  } else if (results.some((r) => r.outcome === 'auth-failed')) {
    fixes.push(
      'The server rejected the user/password. Make DATABASE_URL match POSTGRES_USER/POSTGRES_PASSWORD in .env. ' +
        'Note: Docker applies POSTGRES_PASSWORD only when the data volume is first created.',
    );
  }
}

// ── 3. Gemini ─────────────────────────────────────────────────────────
console.log('\nGemini (voice commands)');
const key = process.env.GEMINI_API_KEY ?? '';
if (!key) {
  bad(
    'GEMINI_API_KEY is not set: voice commands will answer "AI not available" (manual entry still works)',
  );
} else {
  const source = env.overriddenByEnvironment.includes('GEMINI_API_KEY')
    ? 'system/terminal environment'
    : env.loaded.includes('GEMINI_API_KEY')
      ? '.env'
      : 'environment';
  ok(`GEMINI_API_KEY is set (${key.length} characters, from ${source}; value not shown)`);
  info(
    `model ${process.env.GEMINI_MODEL || 'gemini-3.5-flash (default)'} · fallbacks ${process.env.GEMINI_FALLBACK_MODELS || 'gemini-3.5-flash-lite (default)'}`,
  );
  if (process.argv.includes('--check-ai')) {
    try {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        {
          headers: { 'x-goog-api-key': key },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (res.ok) ok('Google accepted the key (model list request)');
      else
        bad(
          `Google answered HTTP ${res.status}${res.status === 400 || res.status === 403 ? ' — the key is invalid or not allowed' : res.status === 429 ? ' — quota exhausted' : ''}`,
        );
    } catch {
      bad('could not reach generativelanguage.googleapis.com (network/proxy?)');
    }
  } else info('add --check-ai to ask Google whether the key is valid');
}

console.log(fixes.length ? '\nTo fix:' : '\nNo problems found.');
fixes.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
console.log('');
process.exit(databaseOk ? 0 : 1);
