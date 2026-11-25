// Pure helpers for `pnpm db:doctor`. No secrets are ever returned: passwords are reduced to
// "set / not set" and a length.

export type UrlSummary = {
  user: string;
  host: string;
  port: number;
  database: string;
  passwordSet: boolean;
  passwordLength: number;
};

export function describeDatabaseUrl(url: string): UrlSummary {
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  return {
    user: decodeURIComponent(u.username),
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port || 5432),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    passwordSet: password.length > 0,
    passwordLength: password.length,
  };
}

/** Same URL, pointed at one specific address (IPv6 needs brackets). */
export function withHost(url: string, address: string): string {
  const u = new URL(url);
  u.hostname = address.includes(':') ? `[${address}]` : address;
  return u.toString();
}

export type ServerKind = 'docker-linux' | 'windows-native' | 'other';

/** Which PostgreSQL answered, from `SELECT version()`. */
export function classifyServer(version: string): ServerKind {
  if (/visual c\+\+|windows|mingw|msvc/i.test(version)) return 'windows-native';
  if (/linux/i.test(version)) return 'docker-linux';
  return 'other';
}

export type ConnectionOutcome = 'ok' | 'auth-failed' | 'unreachable' | 'other-error';

/** All strings in an error and its nested causes/meta (own properties, a few levels deep). */
function collectText(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > 4) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value !== 'object') return '';
  const parts = value instanceof Error ? [value.name, value.message] : [];
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === 'stack') continue;
    parts.push(collectText((value as Record<string, unknown>)[key], depth + 1));
  }
  return parts.join(' ');
}

/** Classifies an error from the runtime Prisma/pg adapter. */
export function classifyConnectionError(error: unknown): ConnectionOutcome {
  const text = collectText(error);
  if (/AuthenticationFailed|28P01|password authentication failed|P1000/.test(text))
    return 'auth-failed';
  if (
    /DatabaseNotReachable|ECONNREFUSED|Can't reach database|P1001|ETIMEDOUT|timed out/i.test(text)
  ) {
    return 'unreachable';
  }
  return 'other-error';
}

/** PIDs listening on a TCP port, from Windows `netstat -ano -p TCP` output. */
export function parseNetstatListeners(output: string, port: number): number[] {
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    // Proto  Local Address  Foreign Address  State  PID
    if (cols.length < 5 || !/^TCP/i.test(cols[0]!) || !/^LISTENING$/i.test(cols[3]!)) continue;
    if (cols[1]!.endsWith(`:${port}`)) pids.add(Number(cols[4]));
  }
  return [...pids].filter((p) => Number.isInteger(p) && p > 0);
}

/** Image name from Windows `tasklist /FO CSV /NH` output for one PID. */
export function parseTasklistName(output: string): string | null {
  const first = output.split(/\r?\n/).find((l) => l.startsWith('"'));
  return first ? (first.split('","')[0]?.replace(/^"/, '') ?? null) : null;
}

/** A process name that is a PostgreSQL server installed on Windows (not Docker). */
export const isNativePostgresProcess = (name: string): boolean => /^postgres(\.exe)?$/i.test(name);
