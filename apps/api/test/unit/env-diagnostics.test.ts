import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyConnectionError,
  classifyServer,
  describeDatabaseUrl,
  isNativePostgresProcess,
  parseNetstatListeners,
  parseTasklistName,
  withHost,
} from '../../src/config/dbDiagnostics.js';
import { INTENTIONAL_ENV, loadRootEnvFile } from '../../src/config/loadEnvFile.js';

const touched: string[] = [];
function envFile(content: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'bb-env-'));
  const file = join(dir, '.env');
  writeFileSync(file, content);
  return file;
}
function setEnv(name: string, value: string | undefined) {
  touched.push(name);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
afterEach(() => {
  for (const name of touched.splice(0)) delete process.env[name];
});

describe('root .env loader', () => {
  it('loads values the environment does not already have', () => {
    setEnv('BB_T_A', undefined);
    const report = loadRootEnvFile({ file: envFile('BB_T_A=from-file\n'), warn: null });
    expect(process.env.BB_T_A).toBe('from-file');
    expect(report).toMatchObject({ found: true, loaded: ['BB_T_A'], overriddenByEnvironment: [] });
  });

  it('handles Windows line endings and a Notepad byte-order mark on the first variable', () => {
    setEnv('BB_T_URL', undefined);
    setEnv('BB_T_KEY', undefined);
    const file = envFile(
      Buffer.from('﻿BB_T_URL=postgresql://u:p@127.0.0.1:5432/db\r\nBB_T_KEY=abc\r\n', 'utf8'),
    );
    const report = loadRootEnvFile({ file, warn: null });
    expect(report.hadBom).toBe(true);
    expect(process.env.BB_T_URL).toBe('postgresql://u:p@127.0.0.1:5432/db');
    expect(process.env.BB_T_KEY).toBe('abc');
  });

  it('keeps an environment value but reports the override by name only', () => {
    setEnv('BB_T_DB', 'postgresql://stale:secret-value@localhost/old');
    const warnings: string[] = [];
    const report = loadRootEnvFile({
      file: envFile('BB_T_DB=postgresql://new@127.0.0.1/db\n'),
      warn: (m) => warnings.push(m),
    });
    expect(process.env.BB_T_DB).toBe('postgresql://stale:secret-value@localhost/old');
    expect(report.overriddenByEnvironment).toEqual(['BB_T_DB']);
    expect(warnings[0]).toContain('BB_T_DB');
    expect(warnings[0]).not.toContain('secret-value');
  });

  it('does not warn about deliberate overrides or empty .env values', () => {
    setEnv('BB_T_DB', 'postgresql://test-db');
    setEnv('BB_T_EMPTY', 'set-elsewhere');
    setEnv(INTENTIONAL_ENV, 'BB_T_DB');
    const report = loadRootEnvFile({
      file: envFile('BB_T_DB=postgresql://dev-db\nBB_T_EMPTY=\n'),
      warn: null,
    });
    expect(report.overriddenByEnvironment).toEqual([]);
  });

  it('reports a missing file without failing', () => {
    expect(
      loadRootEnvFile({ file: join(tmpdir(), 'does-not-exist', '.env'), warn: null }).found,
    ).toBe(false);
  });
});

describe('database diagnostics', () => {
  it('summarises a URL without exposing the password', () => {
    const s = describeDatabaseUrl(
      'postgresql://boltabiz:p%40ss@127.0.0.1:5433/boltabiz?schema=public',
    );
    expect(s).toEqual({
      user: 'boltabiz',
      host: '127.0.0.1',
      port: 5433,
      database: 'boltabiz',
      passwordSet: true,
      passwordLength: 4,
    });
    expect(JSON.stringify(s)).not.toContain('p@ss');
  });

  it('targets one address, bracketing IPv6', () => {
    expect(withHost('postgresql://u:p@localhost:5432/db', '::1')).toBe(
      'postgresql://u:p@[::1]:5432/db',
    );
    expect(withHost('postgresql://u:p@localhost:5432/db', '127.0.0.1')).toBe(
      'postgresql://u:p@127.0.0.1:5432/db',
    );
  });

  it('tells the Docker server from a PostgreSQL installed on Windows', () => {
    expect(
      classifyServer(
        'PostgreSQL 16.16 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit',
      ),
    ).toBe('docker-linux');
    expect(classifyServer('PostgreSQL 16.4, compiled by Visual C++ build 1940, 64-bit')).toBe(
      'windows-native',
    );
  });

  it('classifies adapter errors', () => {
    expect(classifyConnectionError({ cause: { kind: 'AuthenticationFailed' } })).toBe(
      'auth-failed',
    );
    expect(
      classifyConnectionError(new Error('password authentication failed for user "boltabiz"')),
    ).toBe('auth-failed');
    expect(
      classifyConnectionError(new Error("Can't reach database server at 127.0.0.1:5432")),
    ).toBe('unreachable');
    expect(classifyConnectionError(new Error('something else'))).toBe('other-error');
  });

  it('finds which Windows processes listen on the port', () => {
    const netstat = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:5432           0.0.0.0:0              LISTENING       4120',
      '  TCP    [::]:5432              [::]:0                 LISTENING       4120',
      '  TCP    127.0.0.1:5432         0.0.0.0:0              LISTENING       9876',
      '  TCP    127.0.0.1:54320        0.0.0.0:0              LISTENING       111',
      '  TCP    127.0.0.1:5432         127.0.0.1:50000        ESTABLISHED     9876',
    ].join('\r\n');
    expect(parseNetstatListeners(netstat, 5432)).toEqual([4120, 9876]);
    expect(parseTasklistName('"postgres.exe","4120","Services","0","25,000 K"\r\n')).toBe(
      'postgres.exe',
    );
    expect(
      parseTasklistName('INFO: No tasks are running which match the specified criteria.'),
    ).toBeNull();
    expect(isNativePostgresProcess('postgres.exe')).toBe(true);
    expect(isNativePostgresProcess('com.docker.backend.exe')).toBe(false);
  });
});
