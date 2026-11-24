/**
 * Deterministic matching of spoken names ("Sharma ji", "godown 2", "kilo") to records.
 * No fuzzy guessing: a name either matches exactly, or all spoken words appear in a known
 * name. Ties are reported as ambiguous so the user chooses.
 */

const HONORIFICS = new Set([
  'ji',
  'jee',
  'bhai',
  'bhaiya',
  'sahab',
  'saheb',
  'seth',
  'shri',
  'sri',
  'mr',
  'जी',
  'भाई',
  'साहब',
  'सेठ',
  'श्री',
]);

export function normalizeForMatch(value: string): string {
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.,;:!?'"()[\]{}]/g, ' ')
    .split(/\s+/)
    .filter((token) => token && !HONORIFICS.has(token))
    .join(' ');
}

export type Candidate = { id: string; names: readonly (string | null | undefined)[] };

export type MatchResult =
  { kind: 'unique'; id: string } | { kind: 'ambiguous'; ids: string[] } | { kind: 'none' };

function score(mention: string, name: string): number {
  if (!mention || !name) return 0;
  if (mention === name) return 2;
  const nameTokens = new Set(name.split(' '));
  return mention.split(' ').every((t) => nameTokens.has(t)) ? 1 : 0;
}

export function matchByName(mention: string, candidates: readonly Candidate[]): MatchResult {
  const m = normalizeForMatch(mention);
  if (!m) return { kind: 'none' };
  let best = 0;
  let ids: string[] = [];
  for (const c of candidates) {
    const s = Math.max(0, ...c.names.map((n) => (n ? score(m, normalizeForMatch(n)) : 0)));
    if (s === 0) continue;
    if (s > best) {
      best = s;
      ids = [c.id];
    } else if (s === best && !ids.includes(c.id)) {
      ids.push(c.id);
    }
  }
  if (ids.length === 0) return { kind: 'none' };
  if (ids.length === 1) return { kind: 'unique', id: ids[0]! };
  return { kind: 'ambiguous', ids };
}

const ORDINALS: Record<string, number> = {
  pehla: 1,
  pahla: 1,
  first: 1,
  ek: 1,
  dusra: 2,
  doosra: 2,
  second: 2,
  do: 2,
  teesra: 3,
  tisra: 3,
  third: 3,
  teen: 3,
  chautha: 4,
  fourth: 4,
  char: 4,
};

/**
 * Godowns are usually spoken by number ("godown 2", "G2", "dusra godown") or by name
 * ("mandi wala"). A number maps to the code G<n> or <n>.
 */
export function matchGodown(
  mention: string,
  godowns: readonly { id: string; code: string; name: string; nameHi: string | null }[],
): MatchResult {
  const m = normalizeForMatch(mention);
  const digit = /(?:^|\D)(\d{1,3})(?:\D|$)/.exec(m)?.[1];
  const ordinal = m.split(' ').find((t) => ORDINALS[t] !== undefined);
  const number = digit ? Number(digit) : ordinal ? ORDINALS[ordinal] : undefined;
  if (number !== undefined) {
    const hits = godowns.filter((g) => {
      const code = g.code.toLowerCase();
      return code === `g${number}` || code === String(number);
    });
    if (hits.length === 1) return { kind: 'unique', id: hits[0]!.id };
  }
  const byCode = godowns.filter((g) => g.code.toLowerCase() === m.replace(/\s+/g, ''));
  if (byCode.length === 1) return { kind: 'unique', id: byCode[0]!.id };

  const stripped = m
    .split(' ')
    .filter(
      (t) =>
        ![
          'godown',
          'गोदाम',
          'warehouse',
          'wala',
          'wale',
          'vala',
          'mein',
          'se',
          'ka',
          'ke',
        ].includes(t),
    )
    .join(' ');
  return matchByName(
    stripped,
    godowns.map((g) => ({ id: g.id, names: [g.name, g.nameHi, g.code] })),
  );
}
