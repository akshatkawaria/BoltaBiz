/**
 * Natural answers to BoltaBiz's follow-up questions, read deterministically (no AI):
 * "50 kilo", "pachaas kilo ki", "doosri wali", "dono Godown 1 se",
 * "Advik ki Godown 1 se aur Akshat ki Godown 2 se". Shared by the web form and tests.
 * Kept free of zod so the browser bundle stays small.
 */

const UNITS: Record<string, number> = {
  ek: 1,
  एक: 1,
  one: 1,
  do: 2,
  दो: 2,
  two: 2,
  teen: 3,
  तीन: 3,
  three: 3,
  char: 4,
  chaar: 4,
  चार: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  पांच: 5,
  पाँच: 5,
  five: 5,
  chhe: 6,
  chhah: 6,
  छह: 6,
  छः: 6,
  six: 6,
  saat: 7,
  सात: 7,
  seven: 7,
  aath: 8,
  आठ: 8,
  eight: 8,
  nau: 9,
  नौ: 9,
  nine: 9,
  das: 10,
  दस: 10,
  ten: 10,
  gyarah: 11,
  ग्यारह: 11,
  barah: 12,
  baarah: 12,
  बारह: 12,
  pandrah: 15,
  पंद्रह: 15,
  fifteen: 15,
  bees: 20,
  बीस: 20,
  twenty: 20,
  pachchees: 25,
  pachees: 25,
  पच्चीस: 25,
  'twenty five': 25,
  tees: 30,
  तीस: 30,
  thirty: 30,
  paintees: 35,
  पैंतीस: 35,
  chalis: 40,
  chaalis: 40,
  chaalees: 40,
  chalees: 40,
  चालीस: 40,
  forty: 40,
  paintalis: 45,
  पैंतालीस: 45,
  pachas: 50,
  pachaas: 50,
  पचास: 50,
  fifty: 50,
  saath: 60,
  साठ: 60,
  sixty: 60,
  sattar: 70,
  सत्तर: 70,
  pachhattar: 75,
  पचहत्तर: 75,
  assi: 80,
  अस्सी: 80,
  eighty: 80,
  nabbe: 90,
  नब्बे: 90,
  sau: 100,
  सौ: 100,
  hundred: 100,
};
const ORDINALS: Record<string, number> = {
  pehli: 0,
  pehla: 0,
  pehle: 0,
  pahli: 0,
  pahla: 0,
  pahle: 0,
  first: 0,
  पहली: 0,
  पहला: 0,
  पहले: 0,
  doosri: 1,
  dusri: 1,
  doosra: 1,
  dusra: 1,
  doosre: 1,
  dusre: 1,
  second: 1,
  दूसरी: 1,
  दूसरा: 1,
  दूसरे: 1,
  teesri: 2,
  tisri: 2,
  teesra: 2,
  teesre: 2,
  third: 2,
  तीसरी: 2,
  तीसरा: 2,
  तीसरे: 2,
};

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
    .split(/[^\p{L}\p{M}\d.]+/u)
    .filter(Boolean);

/** The first number in the text: digits ("50", "३०", "37.5") or a number word ("pachaas"). */
export function spokenNumber(text: string): string | null {
  for (const w of words(text)) {
    if (/^\d+(\.\d+)?$/.test(w)) return String(Number(w));
    if (w in UNITS) return String(UNITS[w]);
  }
  return null;
}

/**
 * The weight of one package from an answer like "50 kilo", "pachaas kilo ki", "30 kg wali" or,
 * when sizes are offered, "doosri wali". Returns the weight as a number string, or null.
 */
export function parsePackageSizeAnswer(
  text: string,
  offered: readonly string[] = [],
): string | null {
  const n = spokenNumber(text);
  if (n && Number(n) > 0) return n;
  for (const w of words(text)) {
    const i = ORDINALS[w];
    if (i !== undefined && offered[i]) return offered[i];
  }
  return null;
}

export type GodownRef = { id: string; code: string; name: string; nameHi?: string | null };

/** Godowns named in the text, in order of mention, with where each was named. */
export function godownsIn(text: string, godowns: readonly GodownRef[]) {
  const lower = text.toLowerCase().replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)));
  const byNumber = (n: number) =>
    godowns.find((g) => g.code.toLowerCase() === `g${n}`) ??
    [...godowns].sort((a, b) => a.code.localeCompare(b.code))[n - 1];
  const found: { at: number; godown: GodownRef }[] = [];
  const add = (at: number, g: GodownRef | undefined) => {
    if (g && !found.some((f) => Math.abs(f.at - at) < 3)) found.push({ at, godown: g });
  };
  const num =
    '(\\d+|' +
    Object.keys(UNITS)
      .filter((k) => UNITS[k]! <= 9)
      .join('|') +
    ')';
  for (const m of lower.matchAll(
    new RegExp(
      `(?:godown|godaam|godam|गोदाम)\\s*(?:no\\.?|number|नंबर)?\\s*${num}(?![\\p{L}\\d])`,
      'gu',
    ),
  ))
    add(m.index, byNumber(/^\d+$/.test(m[1]!) ? Number(m[1]) : UNITS[m[1]!]!));
  for (const m of lower.matchAll(/(?<![\p{L}\d])g\s*-?\s*(\d+)(?![\p{L}\d])/gu))
    add(m.index, byNumber(Number(m[1])));
  for (const m of lower.matchAll(
    /(\p{L}+)\s+(?:wale\s+|vale\s+|वाले\s+)?(?:godown|godaam|गोदाम)/gu,
  )) {
    const i = ORDINALS[m[1]!];
    if (i !== undefined) add(m.index, [...godowns].sort((a, b) => a.code.localeCompare(b.code))[i]);
  }
  for (const g of godowns)
    for (const name of [g.name, g.nameHi].filter((x): x is string => Boolean(x))) {
      const at = lower.indexOf(name.toLowerCase());
      if (at >= 0) add(at, g);
    }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * Where each sale's goods come from, from one answer for several sales:
 * "Dono Godown 1 se" / "both from G2" → every sale; "Advik ki Godown 1 se aur Akshat ki
 * Godown 2 se" → each named sale its own godown. Returns sale key → godown id, or null when
 * the answer does not settle every sale (the user is then asked to choose).
 */
export function parseSaleGodownAnswer(
  text: string,
  godowns: readonly GodownRef[],
  sales: readonly { key: string; party: string | null }[],
): Record<string, string> | null {
  const refs = godownsIn(text, godowns);
  if (refs.length === 0) return null;
  const lower = text.toLowerCase();
  const named = sales
    .map((s) => ({ ...s, at: s.party ? partyAt(lower, s.party) : -1 }))
    .filter((s) => s.at >= 0)
    .sort((a, b) => a.at - b.at);
  const distinct = new Set(refs.map((r) => r.godown.id));
  // One godown for all: "dono G1 se", "sab Godown 2 se", or a single godown with no names.
  if (
    distinct.size === 1 &&
    (named.length === 0 ||
      named.length === sales.length ||
      /\b(dono|donon|both|sab|sabhi|all|ek hi)\b|दोनों|सब|एक ही/u.test(lower))
  ) {
    const id = refs[0]!.godown.id;
    return Object.fromEntries(sales.map((s) => [s.key, id]));
  }
  if (named.length !== sales.length) return null;
  // Each named sale takes the first godown said after its name (before the next name).
  const result: Record<string, string> = {};
  named.forEach((s, i) => {
    const end = named[i + 1]?.at ?? Infinity;
    const ref =
      refs.find((r) => r.at > s.at && r.at < end) ?? refs.filter((r) => r.at < s.at).pop();
    if (ref) result[s.key] = ref.godown.id;
  });
  return Object.keys(result).length === sales.length ? result : null;
}

function partyAt(lower: string, party: string): number {
  const full = lower.indexOf(party.toLowerCase());
  if (full >= 0) return full;
  const first = party.toLowerCase().split(/\s+/)[0]!;
  const m = new RegExp(`(?<![\\p{L}])${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').exec(
    lower,
  );
  return m ? m.index : -1;
}
