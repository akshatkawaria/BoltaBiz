import { describe, expect, it } from 'vitest';
import { createAutoSender, shouldSend } from './autoSend';
import {
  DEFAULT_SPEECH_RATE,
  pickVoice,
  SPEECH_RATES,
  speakable,
  speechRate,
  utteranceSettings,
} from './speech';

/** A manual clock: timers fire only when the test says time has passed. */
function clock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      timers = timers.filter((t) => t.id !== id);
    },
    advance(ms: number) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) {
        timers = timers.filter((x) => x !== t);
        t.fn();
      }
    },
  };
}

describe('auto-send after dictation pauses', () => {
  const setup = (o: { enabled?: boolean; busy?: () => boolean } = {}) => {
    const c = clock();
    const sent: string[] = [];
    const sender = createAutoSender({
      enabled: () => o.enabled ?? true,
      busy: o.busy ?? (() => false),
      send: (t) => sent.push(t),
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    return { c, sent, sender };
  };

  it('sends 1.5 s after the text stops changing, once', () => {
    const { c, sent, sender } = setup();
    sender.changed('Suraj se 5 bori');
    c.advance(1000);
    sender.changed('Suraj se 5 bori chawal'); // Wispr Flow still typing
    c.advance(1000);
    expect(sent).toEqual([]);
    c.advance(600);
    expect(sent).toEqual(['Suraj se 5 bori chawal']);
    c.advance(5000);
    expect(sent).toHaveLength(1);
  });

  it('does nothing when turned off, for empty text, or after Enter cancelled it', () => {
    const off = setup({ enabled: false });
    off.sender.changed('haan');
    off.c.advance(5000);
    expect(off.sent).toEqual([]);
    const on = setup();
    on.sender.changed('   ');
    on.c.advance(5000);
    on.sender.changed('haan');
    on.sender.cancel();
    on.c.advance(5000);
    expect(on.sent).toEqual([]);
    expect(shouldSend('  \n ')).toBe(false);
  });

  it('waits for an in-flight message instead of sending twice at once', () => {
    let busy = true;
    const { c, sent, sender } = setup({ busy: () => busy });
    sender.changed('dono Godown 1 se');
    c.advance(1600);
    expect(sent).toEqual([]);
    busy = false;
    c.advance(1600);
    expect(sent).toEqual(['dono Godown 1 se']);
  });
});

describe('spoken replies', () => {
  it('reads rupees in the reply’s language and drops symbols', () => {
    expect(speakable('कुल ₹12,000 है। *पक्का* करें?', 'hi')).toBe('कुल 12,000 रुपये है। पक्का करें?');
    expect(speakable('Total ₹12,000. *Confirm*?', 'en')).toBe('Total 12,000 rupees. Confirm?');
  });

  const v = (lang: string, name = lang) => ({ lang, name });
  it('speaks Hindi only with a Hindi voice — never an English one', () => {
    expect(pickVoice([v('en-US'), v('en-IN'), v('hi-IN', 'Hindi')], 'hi')?.name).toBe('Hindi');
    expect(pickVoice([v('en-US'), v('hi_IN', 'Kalpana')], 'hi')?.name).toBe('Kalpana');
    expect(pickVoice([v('en-US'), v('en-IN'), v('en-GB')], 'hi')).toBeNull();
    expect(pickVoice([], 'hi')).toBeNull();
  });

  it('speaks English with an English voice, Indian English first', () => {
    expect(pickVoice([v('hi-IN'), v('en-US'), v('en-IN')], 'en')?.lang).toBe('en-IN');
    expect(pickVoice([v('hi-IN'), v('en-GB')], 'en')?.lang).toBe('en-GB');
    expect(pickVoice([v('hi-IN')], 'en')).toBeNull();
  });
});

describe('speaking speed', () => {
  it('offers 1.0×, 1.15×, 1.25× and 1.4×, with 1.25× by default', () => {
    expect([...SPEECH_RATES]).toEqual([1, 1.15, 1.25, 1.4]);
    expect(DEFAULT_SPEECH_RATE).toBe(1.25);
  });

  it('keeps a chosen speed and falls back to 1.25× for anything else', () => {
    for (const r of SPEECH_RATES) expect(speechRate(r)).toBe(r);
    for (const bad of [undefined, null, '1.4', 2, 0.5, Number.NaN])
      expect(speechRate(bad)).toBe(1.25);
  });

  it('Hindi and English replies both use the selected speed, with their own voice', () => {
    const hindi = { lang: 'hi-IN', name: 'Hindi' };
    const english = { lang: 'en-IN', name: 'English' };
    for (const rate of SPEECH_RATES) {
      expect(utteranceSettings('एक बोरी कितने किलो की है?', 'hi', hindi, rate)).toMatchObject({
        rate,
        lang: 'hi-IN',
        voice: hindi,
        pitch: 1,
      });
      expect(utteranceSettings('How many kilograms?', 'en', english, rate)).toMatchObject({
        rate,
        lang: 'en-IN',
        voice: english,
        pitch: 1,
      });
    }
    expect(utteranceSettings('ठीक है', 'hi', hindi, undefined).rate).toBe(1.25);
  });

  it('keeps clear pauses at faster speeds: dashes become commas, punctuation stays', () => {
    expect(speakable('ठीक है — कुछ भी दर्ज नहीं हुआ।', 'hi')).toBe('ठीक है, कुछ भी दर्ज नहीं हुआ।');
    expect(speakable('Done — 3 entries recorded.', 'en')).toBe('Done, 3 entries recorded.');
  });
});
