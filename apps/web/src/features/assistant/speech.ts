/**
 * Optional spoken replies (browser text-to-speech). Only the assistant's replies are spoken:
 * input always comes from Wispr Flow or the keyboard. The voice follows the conversation's
 * language — Hindi replies are spoken ONLY by an installed Hindi voice, never by an English
 * one (which would read Devanagari unintelligibly); without one the page says so instead.
 */
export type SpeechLang = 'hi' | 'en';
export type VoiceLike = { lang: string; name: string };

/** Words a speech engine reads well: "₹12,000" → "12,000 rupaye/rupees", no symbols. */
export function speakable(text: string, lang: SpeechLang = 'hi'): string {
  return text
    .replace(/₹\s?(\d[\d,]*(?:\.\d+)?)/g, lang === 'hi' ? '$1 रुपये' : '$1 rupees')
    .replace(/[*_#`>|“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([?.!,।])/g, '$1')
    .trim();
}

/** The voice for a language: Hindi only from a Hindi voice; English preferably Indian English. */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang: SpeechLang): V | null {
  const code = (v: V) => v.lang.toLowerCase().replace('_', '-');
  if (lang === 'hi')
    return (
      voices.find((v) => code(v) === 'hi-in') ??
      voices.find((v) => code(v).startsWith('hi')) ??
      null
    );
  return (
    voices.find((v) => code(v) === 'en-in') ?? voices.find((v) => code(v).startsWith('en')) ?? null
  );
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** Browsers load their voice list lazily: wait briefly for it. */
function voices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length > 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

/**
 * Speaks a reply in its language, replacing anything still being spoken. Returns 'no-voice'
 * (and stays silent) when this device has no voice for that language.
 */
export async function speak(
  text: string,
  lang: SpeechLang,
): Promise<'spoken' | 'no-voice' | 'unavailable'> {
  if (!speechAvailable() || !text.trim()) return 'unavailable';
  const voice = pickVoice(await voices(), lang);
  if (!voice) return 'no-voice';
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(speakable(text, lang));
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = 1;
  synth.speak(u);
  return 'spoken';
}

export function stopSpeaking(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
