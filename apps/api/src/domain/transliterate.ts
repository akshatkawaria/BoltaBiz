/**
 * Devanagari → Latin transliteration and phonetic keys, so a name dictated in Hindi script
 * ("रमेश किराना") can be compared with the same name stored in English ("Ramesh Kirana").
 *
 * This is deliberately simple and deterministic: it does not need to produce a "correct"
 * romanisation, only one that lands close to how Indian names are usually spelled in English.
 * The phonetic key then removes the spelling differences that remain (sh/s, aa/a, w/v, …).
 */

const VOWELS: Record<string, string> = {
  अ: 'a',
  आ: 'aa',
  इ: 'i',
  ई: 'ii',
  उ: 'u',
  ऊ: 'uu',
  ऋ: 'ri',
  ए: 'e',
  ऐ: 'ai',
  ओ: 'o',
  औ: 'au',
  ऑ: 'o',
  ऍ: 'e',
};

const MATRAS: Record<string, string> = {
  'ा': 'aa',
  'ि': 'i',
  'ी': 'ii',
  'ु': 'u',
  'ू': 'uu',
  'ृ': 'ri',
  'े': 'e',
  'ै': 'ai',
  'ो': 'o',
  'ौ': 'au',
  'ॉ': 'o',
  'ॅ': 'e',
};

const CONSONANTS: Record<string, string> = {
  क: 'k',
  ख: 'kh',
  ग: 'g',
  घ: 'gh',
  ङ: 'n',
  च: 'ch',
  छ: 'chh',
  ज: 'j',
  झ: 'jh',
  ञ: 'n',
  ट: 't',
  ठ: 'th',
  ड: 'd',
  ढ: 'dh',
  ण: 'n',
  त: 't',
  थ: 'th',
  द: 'd',
  ध: 'dh',
  न: 'n',
  प: 'p',
  फ: 'ph',
  ब: 'b',
  भ: 'bh',
  म: 'm',
  य: 'y',
  र: 'r',
  ल: 'l',
  ळ: 'l',
  व: 'v',
  श: 'sh',
  ष: 'sh',
  स: 's',
  ह: 'h',
};

/** Consonant + nukta (NFC keeps these decomposed). */
const NUKTA: Record<string, string> = {
  क: 'k',
  ख: 'kh',
  ग: 'g',
  ज: 'z',
  ड: 'r',
  ढ: 'rh',
  फ: 'f',
  य: 'y',
};

const HALANT = '्';
const NUKTA_SIGN = '़';
const NASAL = new Set(['ं', 'ँ']);
const VISARGA = 'ः';

/**
 * English business words that Hindi speakers write phonetically in Devanagari and that the
 * generic rules romanise too far from the English spelling.
 */
const WORDS: Record<string, string> = {
  स्टोर: 'store',
  स्टोर्स: 'stores',
  ट्रेडर्स: 'traders',
  ट्रेडर: 'trader',
  किराना: 'kirana',
  जनरल: 'general',
  फूड्स: 'foods',
  फ़ूड्स: 'foods',
  मिल: 'mill',
  मिल्स: 'mills',
  मार्ट: 'mart',
  शॉप: 'shop',
  सेंटर: 'centre',
  प्रोविज़न: 'provision',
  प्रोविजन: 'provision',
  ब्रदर्स: 'brothers',
  ब्रदर: 'brother',
  एंटरप्राइजेज: 'enterprises',
  एंटरप्राइज़ेज़: 'enterprises',
  इंटरप्राइजेज: 'enterprises',
  एंटरप्राइज: 'enterprise',
  एंड: 'and',
  संस: 'sons',
  कंपनी: 'company',
  कम्पनी: 'company',
  ट्रेडिंग: 'trading',
  इंडस्ट्रीज: 'industries',
  एजेंसी: 'agency',
  एजेंसीज: 'agencies',
};

type Unit = { cons: string; vowel: string; inherent: boolean; nasal: boolean; dropped?: boolean };

const isDevanagari = (s: string) => /[ऀ-ॿ]/.test(s);

/** Romanises one Devanagari word with a simple schwa-deletion rule. */
function transliterateWord(word: string): string {
  const known = WORDS[word];
  if (known) return known;
  const chars = [...word];
  const units: Unit[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (CONSONANTS[ch] !== undefined) {
      let cons = CONSONANTS[ch];
      if (chars[i + 1] === NUKTA_SIGN) {
        cons = NUKTA[ch] ?? cons;
        i++;
      }
      const next = chars[i + 1];
      if (next === HALANT) {
        units.push({ cons, vowel: '', inherent: false, nasal: false });
        i++;
      } else if (next !== undefined && MATRAS[next] !== undefined) {
        units.push({ cons, vowel: MATRAS[next], inherent: false, nasal: false });
        i++;
      } else {
        units.push({ cons, vowel: 'a', inherent: true, nasal: false });
      }
    } else if (VOWELS[ch] !== undefined) {
      units.push({ cons: '', vowel: VOWELS[ch], inherent: false, nasal: false });
    } else if (NASAL.has(ch)) {
      const last = units.at(-1);
      if (last) last.nasal = true;
      else units.push({ cons: 'n', vowel: '', inherent: false, nasal: false });
    } else if (ch === VISARGA || ch === NUKTA_SIGN || ch === HALANT) {
      // no sound of its own here
    } else if (ch === 'ॐ') {
      units.push({ cons: '', vowel: 'om', inherent: false, nasal: false });
    } else if (/[a-z0-9]/i.test(ch)) {
      units.push({ cons: ch.toLowerCase(), vowel: '', inherent: false, nasal: false });
    }
  }

  // Schwa deletion: a word-final inherent "a" is silent (रमेश → ramesh), and so is a medial one
  // between two pronounced vowels (जनरल → janral, but not twice in a row).
  const last = units.at(-1);
  if (last?.inherent && !last.nasal && units.length > 1) last.vowel = '';
  for (let i = 1; i < units.length - 1; i++) {
    const u = units[i]!;
    const prev = units[i - 1]!;
    const next = units[i + 1]!;
    if (u.inherent && !u.nasal && prev.vowel && !prev.dropped && next.cons && next.vowel) {
      u.vowel = '';
      u.dropped = true;
    }
  }

  return units.map((u) => u.cons + u.vowel + (u.nasal ? 'n' : '')).join('');
}

/** Romanises any Devanagari words in `text`; Latin text passes through unchanged. */
export function toLatin(text: string): string {
  const nfc = text.normalize('NFC');
  if (!isDevanagari(nfc)) return nfc;
  return nfc
    .split(/(\s+)/)
    .map((part) => (isDevanagari(part) ? transliterateWord(part) : part))
    .join('');
}

/**
 * A phonetic key for one Latin word: folds the spelling choices that vary between
 * romanisations (sh/s, aspirates, w/v, z/j, long vowels, doubled letters, silent final e).
 * `soft` reads c/g before e/i/y as s/j, as in English ("general", "city").
 */
export function phoneticKey(word: string, soft = false): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  // English readings: "general" → jeneral, "city" → sity, "provision" → provijan, "station" → stesan.
  if (soft)
    w = w
      .replace(/sion$/, 'jan')
      .replace(/tion$/, 'san')
      .replace(/c(?=[eiy])/g, 's')
      .replace(/g(?=[eiy])/g, 'j');
  w = w
    .replace(/chh/g, 'C')
    .replace(/ch/g, 'C')
    .replace(/ck/g, 'k')
    .replace(/c/g, 'k')
    .replace(/sh/g, 's')
    .replace(/ph/g, 'f')
    .replace(/([kgjtdbr])h/g, '$1')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/m(?=[pb])/g, 'n')
    .replace(/ee|ii/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/a[iy](?![aeiou])/g, 'e')
    .replace(/au/g, 'o')
    .replace(/y$/, 'i')
    .replace(/(.)\1+/g, '$1')
    .replace(/C/g, 'c');
  if (w.length > 3 && /[^aeiou]e$/.test(w)) w = w.slice(0, -1);
  if (w.length > 2 && w.endsWith('h')) w = w.slice(0, -1);
  return w;
}

/** First letter plus the remaining consonants: "traders" and "tredars" both give "trdrs". */
export function skeleton(key: string): string {
  if (!key) return '';
  return (key[0] + key.slice(1).replace(/[aeiou]/g, '')).replace(/(.)\1+/g, '$1');
}
