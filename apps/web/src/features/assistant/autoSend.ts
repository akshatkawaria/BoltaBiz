/**
 * Auto-send for dictation: Wispr Flow types the owner's words into the box; once the text has
 * not changed for a moment (1.5 s by default) it is sent, so the owner can keep talking
 * without touching the screen. Enter always sends at once. Pure and timer-injectable, so it
 * can be tested without a browser.
 */
export const AUTO_SEND_DELAY_MS = 1500;

export type AutoSender = {
  /** Call on every change of the input. */
  changed(text: string): void;
  /** Stop a pending send (sent by Enter, cleared, or turned off). */
  cancel(): void;
};

export function createAutoSender(opts: {
  delayMs?: number;
  enabled: () => boolean;
  /** True while a message is on its way; a due send waits for it. */
  busy: () => boolean;
  send: (text: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): AutoSender {
  const delay = opts.delayMs ?? AUTO_SEND_DELAY_MS;
  const setT = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let latest = '';
  const fire = () => {
    timer = null;
    if (!opts.enabled() || !shouldSend(latest)) return;
    // Still sending the previous message: try again shortly instead of dropping this one.
    if (opts.busy()) {
      timer = setT(fire, delay);
      return;
    }
    opts.send(latest);
  };
  return {
    changed(text) {
      latest = text;
      if (timer !== null) clearT(timer);
      timer = opts.enabled() && shouldSend(text) ? setT(fire, delay) : null;
    },
    cancel() {
      if (timer !== null) clearT(timer);
      timer = null;
    },
  };
}

/** Empty or whitespace-only messages are never sent. */
export const shouldSend = (text: string) => text.trim().length > 0;
