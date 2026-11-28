import { describe, expect, it } from 'vitest';
import { createAutoSender, shouldSend } from './autoSend';
import { speakable } from './speech';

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
  it('reads rupees and drops symbols', () => {
    expect(speakable('Total ₹12,000 hai. *Confirm* karein?')).toBe(
      'Total 12,000 rupaye hai. Confirm karein?',
    );
  });
});
