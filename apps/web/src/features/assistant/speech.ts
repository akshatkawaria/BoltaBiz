/**
 * Optional spoken replies (browser text-to-speech, Hindi voice when available). Only the
 * assistant's replies are spoken: input always comes from Wispr Flow or the keyboard.
 */

/** Words a speech engine reads well: "₹12,000" → "12,000 rupaye", no symbols. */
export function speakable(text: string): string {
  return text
    .replace(/₹\s?([\d,.]+)/g, '$1 rupaye')
    .replace(/[*_#`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** Speaks a reply, replacing anything still being spoken. */
export function speak(text: string): void {
  if (!speechAvailable() || !text.trim()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(speakable(text));
  u.lang = 'hi-IN';
  const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith('hi'));
  if (voice) u.voice = voice;
  u.rate = 1;
  synth.speak(u);
}

export function stopSpeaking(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
