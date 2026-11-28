import { phoneticKey, skeleton, toLatin } from './transliterate.js';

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
  | { kind: 'unique'; id: string }
  | { kind: 'ambiguous'; ids: string[] }
  /** `suggestions`: weak matches, best first, to list first when the user is asked. */
  | { kind: 'none'; suggestions?: string[] };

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

// ---------------------------------------------------------------------------------------------
// Party names: Hindi or English, with spelling variation.
//
// Parties are stored in English ("Ramesh Kirana") but are often dictated in Devanagari
// ("रमेश किराना") or with a different spelling ("Rames Kiraana"). Both sides are romanised and
// reduced to phonetic keys, then compared word by word. A party is chosen automatically only
// on a confident, clear-cut match; otherwise the user is asked, exactly as before.
// ---------------------------------------------------------------------------------------------

/** Words around a name that are not part of it ("Gupta ji ne", "Sharma ji ko"). */
const PARTY_FILLERS = new Set([
  'ji',
  'ne',
  'ko',
  'se',
  'ka',
  'ki',
  'ke',
  'wale',
  'vale',
  'wala',
  'vala',
  'wali',
  'vali',
  'sahab',
  'saheb',
  'bhai',
  'bhaiya',
  'seth',
  'shri',
  'sri',
  'mr',
]);

/** A word must be at least this similar to a word of the name to count as present. */
const WORD_MATCH = 0.75;
/** Every spoken word must be at least this similar before a party is picked without asking. */
const CONFIDENT = 0.85;
/** How far ahead of the runner-up the best party must be to be picked without asking. */
const MARGIN = 0.1;

type Word = { keys: string[]; skel: string[] };

/** Words that describe a kind of business rather than which one it is. */
const GENERIC_WORDS = [
  'traders',
  'trader',
  'trading',
  'store',
  'stores',
  'kirana',
  'general',
  'mill',
  'mills',
  'enterprises',
  'enterprise',
  'and',
  'sons',
  'brothers',
  'company',
  'co',
  'agency',
  'agencies',
  'shop',
  'mart',
  'foods',
  'provision',
  'provisions',
  'centre',
  'center',
  'industries',
  'bhandar',
];
const GENERIC_KEYS = new Set(GENERIC_WORDS.flatMap((w) => [phoneticKey(w), phoneticKey(w, true)]));

const NAME_HONORIFICS = new Set([
  'ji',
  'bhai',
  'bhaiya',
  'sahab',
  'saheb',
  'seth',
  'shri',
  'sri',
  'mr',
]);

// Compared as phonetic keys ("bhai" → "be", "wale" → "val"), like every other word.
const toKeys = (list: Iterable<string>) =>
  new Set([...list].flatMap((w) => [phoneticKey(w), phoneticKey(w, true)]));
const FILLER_KEYS = toKeys(PARTY_FILLERS);
const HONORIFIC_KEYS = toKeys(NAME_HONORIFICS);

/** Spoken text drops all fillers; stored names drop only honorifics ("sharma ji" alias). */
function words(text: string, spoken: boolean): Word[] {
  const skip = spoken ? FILLER_KEYS : HONORIFIC_KEYS;
  return toLatin(text)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => {
      const keys = [...new Set([phoneticKey(w), phoneticKey(w, true)])].filter(Boolean);
      return { keys, skel: keys.map(skeleton) };
    })
    .filter((w) => w.keys.length > 0 && !w.keys.some((k) => skip.has(k)));
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j]!;
      row[j] = Math.min(up + 1, row[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length]!;
}

/** 1 = same word; ~0.92 = same consonants, different vowels (ट्रेडर्स / traders). */
function wordSimilarity(a: Word, b: Word): number {
  let best = 0;
  for (const [i, ka] of a.keys.entries()) {
    for (const [j, kb] of b.keys.entries()) {
      if (ka === kb) return 1;
      let s = 1 - levenshtein(ka, kb) / Math.max(ka.length, kb.length);
      const sa = a.skel[i]!;
      // Same consonants in the same order, spellings already close: a vowel-spelling difference.
      if (s >= 0.65 && sa.length >= 2 && sa === b.skel[j] && ka[0] === kb[0]) s = Math.max(s, 0.92);
      best = Math.max(best, s);
    }
  }
  return best;
}

/**
 * How well the spoken words fit one name. Every spoken word must be found in the name
 * (as with exact matching); a match that also covers the whole name ranks above a partial one.
 */
function nameScore(spoken: Word[], name: Word[]): { score: number; confidence: number } {
  if (spoken.length === 0 || name.length === 0) return { score: 0, confidence: 0 };
  const used = new Set<number>();
  let total = 0;
  let weakest = 1;
  for (const w of spoken) {
    let best = 0;
    let at = -1;
    name.forEach((n, i) => {
      if (used.has(i)) return;
      const s = wordSimilarity(w, n);
      if (s > best) [best, at] = [s, i];
    });
    if (best < WORD_MATCH) return { score: 0, confidence: 0 };
    used.add(at);
    total += best;
    weakest = Math.min(weakest, best);
  }
  // Confidence is the weakest word: one sloppy word is never carried by a perfect one.
  // A partial name is only confident when the words left out are generic ("Bansal" for
  // Bansal Traders); leaving out a distinctive word ("Kisan Traders" for Kisan MANDI
  // Traders) may be a different business, so it is only a suggestion.
  const skipped = name.filter((_, i) => !used.has(i));
  const distinctiveSkipped = skipped.some((n) => !n.keys.some((k) => GENERIC_KEYS.has(k)));
  const confidence = distinctiveSkipped ? Math.min(weakest, CONFIDENT - 0.05) : weakest;
  const whole = used.size === name.length ? 1 : 0;
  return { score: 1 + whole + total / spoken.length, confidence };
}

/**
 * Matches a spoken party name (Hindi, English or mixed) against the parties' names and
 * aliases. Unique only when the best party is confident and clearly ahead of the rest;
 * near-ties are ambiguous; weak matches are returned as suggestions, never picked.
 */
export function matchPartyName(mention: string, candidates: readonly Candidate[]): MatchResult {
  // A restated name ("Sharma ji, Sharma Kirana Store wale"): use the part that matches best.
  const parts = mention
    .split(/[,;]|\s(?:yani|matlab|i\.e\.)\s/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    const results = parts.map((p) => matchPartyName(p, candidates));
    const unique = results.filter((r) => r.kind === 'unique');
    const ids = new Set(unique.map((r) => (r.kind === 'unique' ? r.id : '')));
    if (ids.size === 1) return unique[0]!;
    if (ids.size > 1) return { kind: 'ambiguous', ids: [...ids] };
    const ambiguous = results.find((r) => r.kind === 'ambiguous');
    if (ambiguous) return ambiguous;
  }
  // Repeated words ("Sharma Sharma Kirana Store") count once.
  const seen = new Set<string>();
  const spoken = words(mention, true).filter((w) => {
    const k = w.keys[0]!;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (spoken.length === 0) return { kind: 'none' };
  const ranked = candidates
    .map((c) => {
      let best = { score: 0, confidence: 0 };
      for (const n of c.names) {
        if (!n) continue;
        const r = nameScore(spoken, words(n, false));
        if (r.score > best.score) best = r;
      }
      return { id: c.id, ...best };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  const top = ranked[0];
  if (!top) return { kind: 'none' };
  const close = ranked.filter((r) => top.score - r.score < MARGIN);
  if (close.length > 1) return { kind: 'ambiguous', ids: close.map((r) => r.id) };
  if (top.confidence >= CONFIDENT) return { kind: 'unique', id: top.id };
  return { kind: 'none', suggestions: ranked.map((r) => r.id) };
}

/**
 * A display name for a party that is not on file yet, from how it was spoken:
 * "रमेश" → "Ramesh" (keeping "रमेश" as an alias), "Advik ji ko" → "Advik".
 */
export function partyNameFromMention(mention: string): { name: string; alias: string | null } {
  // A restated name ("Neha ji, Neha Stores wali"): the fullest part.
  const parts = mention
    .split(/[,;]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const spoken = (
    parts.length > 1 ? parts.reduce((a, b) => (b.length > a.length ? b : a)) : mention
  )
    .normalize('NFC')
    .trim();
  // Drop particles and personal honorifics ("ji", "ko", "bhai"), but keep a leading "Shri"/"श्री":
  // it is part of many business names ("Shri Ganesh Traders").
  const kept = spoken
    .split(/\s+/)
    .filter((w, i) => (i === 0 && /^(shri|sri|श्री)$/i.test(w)) || words(w, true).length > 0);
  const latin = toLatin(kept.join(' '))
    // Romanised Hindi doubles long vowels (kiraanaa); names are written with single ones.
    .replace(/aa/g, 'a')
    .replace(/ii/g, 'i')
    .replace(/uu/g, 'u')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
  const devanagari = /[\u0900-\u097F]/.test(kept.join(' ')) ? kept.join(' ').toLowerCase() : null;
  return { name: (latin || spoken).slice(0, 120), alias: devanagari };
}

/** Words that only say "some customer" ("ek walk-in customer", "koi grahak", "नकद ग्राहक"). */
const ANONYMOUS_WORDS = new Set([
  'ek',
  'koi',
  'a',
  'an',
  'the',
  'kisi',
  'walk',
  'in',
  'walkin',
  'cash',
  'nakad',
  'naqad',
  'grahak',
  'customer',
  'customers',
  'counter',
  'retail',
  'anjaan',
  'unknown',
  'sale',
  'wala',
  'wale',
]);
const ANONYMOUS_CORE = new Set([
  'walk',
  'walkin',
  'grahak',
  'customer',
  'counter',
  'anjaan',
  'unknown',
]);

/** True when the "party" named is just an unnamed / walk-in customer, not a business. */
export function isWalkInCustomer(mention: string): boolean {
  const ws = toLatin(mention)
    .toLowerCase()
    .replace(/aa/g, 'a')
    .split(/[^a-z]+/)
    .filter(Boolean);
  return (
    ws.length > 0 &&
    ws.every((w) => ANONYMOUS_WORDS.has(w)) &&
    ws.some((w) => ANONYMOUS_CORE.has(w))
  );
}

/**
 * Whether every word of a name the AI reported was actually said in the command (any script,
 * spelling-tolerant). Guards against an AI that garbles or invents a name.
 */
export function mentionedIn(mention: string, text: string): boolean {
  const said = words(text, false);
  const named = words(mention, true);
  if (named.length === 0) return true;
  return named.every((w) => said.some((t) => wordSimilarity(w, t) >= CONFIDENT));
}

/** Hindi inflects nouns: "chane" / "चने" are chana / चना. The dictionary form of a word. */
export function nounBaseForm(mention: string): string {
  return mention.replace(/e(?=\s|$)/g, 'a').replace(/े(?=\s|$)/g, 'ा');
}

/**
 * "chawal" is the product named Chawal, not Basmati Chawal (which only has it as an alias):
 * among several matches, the one whose own name is exactly what was said wins.
 */
export function preferOwnName(
  result: MatchResult,
  mention: string,
  candidates: readonly { id: string; ownNames: readonly (string | null | undefined)[] }[],
): MatchResult {
  if (result.kind !== 'ambiguous') return result;
  const said = normalizeForMatch(mention);
  const named = candidates.filter(
    (c) => result.ids.includes(c.id) && c.ownNames.some((n) => n && normalizeForMatch(n) === said),
  );
  return named.length === 1 ? { kind: 'unique', id: named[0]!.id } : result;
}

/** A product as spoken: exact own name first, then names and aliases, then the noun's base form. */
export function matchItemName(
  mention: string,
  items: readonly { id: string; name: string; nameHi: string | null; aliases: readonly string[] }[],
): MatchResult {
  const candidates = items.map((i) => ({ id: i.id, names: [i.name, i.nameHi, ...i.aliases] }));
  const own = items.map((i) => ({ id: i.id, ownNames: [i.name, i.nameHi] }));
  const direct = preferOwnName(matchByName(mention, candidates), mention, own);
  if (direct.kind !== 'none') return direct;
  const base = nounBaseForm(mention);
  return base === mention ? direct : preferOwnName(matchByName(base, candidates), base, own);
}
