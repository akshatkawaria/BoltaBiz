/**
 * Which language the owner is speaking — from the WORDS, not the script. Wispr Flow often types
 * Hindi speech in Roman letters ("Suraj se 5 bori chawal kharida"): that is Hindi. English
 * business words (cash, rate, kg, godown, payment) and names say nothing about the language.
 * Kept free of zod so the browser can use it too.
 */
export type ConversationLanguage = 'hi' | 'en';

/** Hindi grammar and everyday words as Wispr Flow writes them in Roman letters. */
const HINDI = new Set(
  `maine mene humne hamne aapne tumne usne unhone aaj kal parson se ko ka ki ke ne mein mai hai hain tha thi
  hoga hogi honge kiya kiye kar karo karna karke kardo karde kijiye diya diye di dena liya liye lo lena mila mile
  milega kharida kharide kharidi kharidna kharid becha beche bechi bechna bech bheja bheje bhejo bhejna aaya aayi aaye
  gaya gayi gaye rakha rakhe rakhi rakho kitna kitni kitne kya kaun kaunsa kahan kab kyun aur bhi nahi nahin wala wali
  wale bori boriyan katta kattey maal udhaar udhar baaki baki bacha bachi bache dono sab sabhi paise paisa rupaye rupay
  rupiya naam bande banda abhi phir fir usmein isme ismein uska uski unka unki unko usko mujhe mera meri mere hamara
  hamari batao bataiye dikhao chahiye wapas poora pura teen char chaar paanch panch chhe saat aath nau das bees pachaas
  pachas sau hazaar hazar lakh dedh dhai sava paune bhaav bhav keemat kimat hisaab hisab jama nakad naqad bikri kharidi
  godaam bataya bolo boliye theek thik achha accha haan haa ji jee`
    .split(/\s+/)
    .filter(Boolean),
);
/** English function words and verbs that never occur in Hindi sentences. */
const ENGLISH = new Set(
  `i we you he she they it the a an of from to into with for by at on is are was were be been being am did does
  doing have has had will would should could can bought buy buying purchased sold selling sell gave give given got
  received paid owe owes owed today yesterday how much many what which who where when why each bag bags sack sacks
  show tell me my our us your their this that these those there here and but or please kilograms grams left remaining
  stored kept put moved`
    .split(/\s+/)
    .filter(Boolean),
);
/** Short replies and yes/no words: they inherit the conversation's language. */
const SHORT = new Set([
  'haan',
  'haa',
  'ji',
  'jee',
  'ok',
  'okay',
  'yes',
  'no',
  'nahi',
  'nahin',
  'theek',
  'thik',
  'achha',
  'accha',
]);

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z\p{Script=Devanagari}]+/u)
    .filter(Boolean);

export type LanguageEvidence = {
  /** The message's language, or null when it does not say (short answers, names, numbers). */
  lang: ConversationLanguage | null;
  hindi: number;
  english: number;
  words: number;
};

export function detectLanguage(text: string): LanguageEvidence {
  const all = words(text);
  const devanagari = all.filter((w) => /\p{Script=Devanagari}/u.test(w)).length;
  const meaningful = all.filter((w) => !SHORT.has(w));
  const hindi = devanagari + meaningful.filter((w) => HINDI.has(w)).length;
  const english = meaningful.filter((w) => ENGLISH.has(w)).length;
  let lang: ConversationLanguage | null = null;
  // Short replies ("haan", "50 kilo", "cash mein", "Godown 1") never decide the language.
  if (all.length >= 3) {
    if (devanagari > 0 && devanagari >= english) lang = 'hi';
    else if (hindi >= 1 && hindi >= english) lang = 'hi';
    else if (english >= 2 && english > hindi) lang = 'en';
  }
  return { lang, hindi, english, words: all.length };
}

/** "English mein baat karo", "speak in Hindi", "हिंदी में बोलो": an explicit request. */
export function requestedLanguage(text: string): ConversationLanguage | null {
  const t = text.toLowerCase();
  if (/\b(in english|english (please|mein|me|main)|angrezi (mein|me))\b|अंग्रेज़ी में|अंग्रेजी में/u.test(t))
    return 'en';
  if (/\b(in hindi|hindi (please|mein|me|main))\b|हिंदी में|हिन्दी में/u.test(t)) return 'hi';
  return null;
}

/**
 * The conversation's language after this message. The first decisive message sets it (the
 * app's display language decides when the first message does not); afterwards it changes only
 * when the user asks, or clearly speaks a whole sentence in the other language.
 */
export function nextLanguage(
  current: ConversationLanguage | null,
  text: string,
  fallback: ConversationLanguage = 'hi',
): ConversationLanguage {
  const asked = requestedLanguage(text);
  if (asked) return asked;
  const e = detectLanguage(text);
  if (!current) return e.lang ?? fallback;
  if (e.lang && e.lang !== current) {
    const winning = e.lang === 'hi' ? e.hindi : e.english;
    const losing = e.lang === 'hi' ? e.english : e.hindi;
    // A clear switch: a whole sentence in the other language, not a stray word or two.
    if (e.words >= 4 && winning >= 3 && winning >= 3 * losing) return e.lang;
  }
  return current;
}
