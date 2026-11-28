/**
 * Deterministic checks for the conversational assistant, shared by the browser and the tests.
 * Kept free of zod so the browser chunk stays small.
 *
 * The model's function call is only a request: a transaction is recorded only when the user's
 * OWN latest words are an unconditional yes ("haan, record kar do", "confirm", "bilkul save
 * kar do") — or they press the confirm button.
 */

const normalize = (text: string) =>
  ` ${text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[.,!?।;:"'()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;

const YES = [
  'haan',
  'haa',
  'han',
  'haanji',
  'haan ji',
  'ha ji',
  'ji haan',
  'jee haan',
  'yes',
  'yeah',
  'yep',
  'confirm',
  'confirmed',
  'ok',
  'okay',
  'theek hai',
  'thik hai',
  'bilkul',
  'pakka',
  'sahi hai',
  'record kar',
  'save kar',
  'post kar',
  'daal do',
  'dal do',
  'kar do',
  'kardo',
  'kar dijiye',
  'go ahead',
  'please save',
  'save it',
  'record it',
  'हाँ',
  'हां',
  'जी हाँ',
  'जी हां',
  'ठीक है',
  'बिल्कुल',
  'बिलकुल',
  'पक्का',
  'सही है',
  'कर दो',
  'कर दीजिए',
  'कर दीजिये',
  'सेव कर',
  'रिकॉर्ड कर',
  'कन्फर्म',
  'ओके',
];
const NO = [
  'nahi',
  'nahin',
  'nai',
  ' na ',
  ' no ',
  'mat ',
  'ruko',
  'ruk ja',
  'rukiye',
  'wait',
  'cancel',
  'galat',
  'badlo',
  'badal',
  'change',
  'chhodo',
  'rehne do',
  'rahne do',
  'hold on',
  "don't",
  'dont',
  'not yet',
  'abhi nahi',
  'lekin',
  'magar',
  'but',
  'actually',
  'नहीं',
  'नही',
  'मत',
  'रुको',
  'रुकिए',
  'गलत',
  'बदलो',
  'कैंसल',
  'छोड़ो',
  'रहने दो',
  'लेकिन',
  'मगर',
];
const CANCEL = [
  'cancel',
  'rehne do',
  'rahne do',
  'chhodo',
  'chhod do',
  'mat karo',
  'band karo',
  'mat record',
  'discard',
  'forget it',
  'रहने दो',
  'छोड़ो',
  'छोड़ दो',
  'मत करो',
  'कैंसल',
  'रद्द',
];

/** Single words must stand alone; phrases ("record kar") may run on ("record kar do"). */
const has = (said: string, words: readonly string[]) =>
  words.some((w) => {
    const word = w.trim();
    return word.includes(' ') ? said.includes(` ${word}`) : said.includes(` ${word} `);
  });

/**
 * True only for a plain, unconditional yes. Anything with a no, a hesitation, a correction
 * ("haan, lekin 6 bori") or a number (a changed figure) is not a confirmation.
 */
export function isExplicitConfirmation(text: string): boolean {
  const said = normalize(text);
  if (said.trim().length === 0 || said.length > 120) return false;
  if (/[0-9०-९]/.test(said)) return false;
  if (has(said, NO)) return false;
  return has(said, YES);
}

/** "Rehne do", "cancel kar do", "mat karo": drop the pending entries. */
export function isCancellation(text: string): boolean {
  return has(normalize(text), CANCEL);
}

/**
 * One Idempotency-Key per previewed plan: confirming the same preview twice (a repeated "haan",
 * a double tap, a reconnect) replays the first posting instead of recording it again.
 */
export function idempotencyKeyForPreview(previewToken: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < previewToken.length; i++) {
    const c = previewToken.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `assistant-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${previewToken.length}`;
}
