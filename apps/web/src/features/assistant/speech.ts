/**
 * Optional spoken replies (browser text-to-speech). Only the assistant's replies are spoken:
 * input always comes from Wispr Flow or the keyboard. The voice follows the conversation's
 * language — Hindi replies are spoken ONLY by an installed Hindi voice, never by an English
 * one (which would read Devanagari unintelligibly); without one the page says so instead.
 */
export type SpeechLang = 'hi' | 'en';

/** Speaking speeds offered; 1.25× by default keeps the talk moving without sounding rushed. */
export const SPEECH_RATES = [1, 1.15, 1.25, 1.4] as const;
export type SpeechRate = (typeof SPEECH_RATES)[number];
export const DEFAULT_SPEECH_RATE: SpeechRate = 1.25;

/** A stored or chosen speed, or the default when it is not one of the offered speeds. */
export function speechRate(value: unknown): SpeechRate {
  return (SPEECH_RATES as readonly unknown[]).includes(value)
    ? (value as SpeechRate)
    : DEFAULT_SPEECH_RATE;
}
export type VoiceLike = { lang: string; name: string };

/** Words a speech engine reads well: "₹12,000" → "12,000 rupaye/rupees", no symbols. */
export function speakable(text: string, lang: SpeechLang = 'hi'): string {
  return (
    text
      .replace(/₹\s?(\d[\d,]*(?:\.\d+)?)/g, lang === 'hi' ? '$1 रुपये' : '$1 rupees')
      .replace(/[*_#`>|“”]/g, ' ')
      // A dash becomes a comma: a short, natural pause even at a faster speed.
      .replace(/\s*[—–]\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/\s+([?.!,।])/g, '$1')
      .trim()
  );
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
 * How one reply is spoken: its language's voice and the chosen speed (the same for Hindi and
 * English). Pitch stays natural; punctuation is kept so pauses stay clear at faster speeds.
 */
export function utteranceSettings<V extends VoiceLike>(
  text: string,
  lang: SpeechLang,
  voice: V,
  rate: unknown,
): { text: string; lang: string; voice: V; rate: SpeechRate; pitch: number } {
  return { text: speakable(text, lang), lang: voice.lang, voice, rate: speechRate(rate), pitch: 1 };
}

/**
 * Speaks a reply in its language, replacing anything still being spoken. Returns 'no-voice'
 * (and stays silent) when this device has no voice for that language.
 */
export async function speak(
  text: string,
  lang: SpeechLang,
  rate: unknown = DEFAULT_SPEECH_RATE,
): Promise<'spoken' | 'no-voice' | 'unavailable'> {
  if (!speechAvailable() || !text.trim()) return 'unavailable';
  const voice = pickVoice(await voices(), lang);
  if (!voice) return 'no-voice';
  const synth = window.speechSynthesis;
  synth.cancel();
  const how = utteranceSettings(text, lang, voice, rate);
  const u = new SpeechSynthesisUtterance(how.text);
  u.voice = how.voice;
  u.lang = how.lang;
  u.rate = how.rate;
  u.pitch = how.pitch;
  synth.speak(u);
  return 'spoken';
}

export function stopSpeaking(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
