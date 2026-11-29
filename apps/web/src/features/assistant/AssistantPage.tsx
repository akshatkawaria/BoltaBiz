import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { ApiClientError } from '../../api/client';
import type { NewPackageSize } from '../../api/types';
import { hrefFor } from '../../app/routes';
import { Icon } from '../../components/icons';
import { Button, Card, PageHeader } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { SaveSizes } from '../voice/SaveSizes';
import { AssistantPreviewCard } from './AssistantPreviewCard';
import { createAutoSender, shouldSend, type AutoSender } from './autoSend';
import { chatApi, type ChatReply, type Chip } from './chatApi';
import {
  DEFAULT_SPEECH_RATE,
  speak,
  SPEECH_RATES,
  speechAvailable,
  speechRate,
  stopSpeaking,
  type SpeechLang,
} from './speech';

/**
 * The business assistant, as a conversation. The owner speaks through Wispr Flow, which types
 * into the one big box at the bottom; the box keeps focus after every message so dictation
 * always lands there. Enter sends; optionally the message is sent by itself once dictation
 * pauses. One question at a time; nothing is recorded without the owner's confirmation.
 */

type Message =
  | { id: number; role: 'user'; text: string }
  | {
      id: number;
      role: 'assistant';
      text: string;
      question?: { key: string; chips: Chip[] } | null;
      preview?: ChatReply['preview'];
      posted?: ChatReply['posted'];
      error?: { message: string; retry?: string; expired?: boolean } | null;
    };

type Draft = { role: 'user'; text: string } | Omit<Extract<Message, { role: 'assistant' }>, 'id'>;

/** The page's own messages, in the conversation's language (not the app's display language). */
const LOCAL = {
  hi: {
    failed: 'जवाब नहीं मिल पाया — फिर से भेजें। आपकी बातचीत और एंट्री सुरक्षित है।',
    expired: 'यह बातचीत खत्म हो गई (30 मिनट से कोई संदेश नहीं आया)। कुछ भी दर्ज नहीं हुआ — नई बातचीत शुरू करें।',
    stale: 'यह पुराना पूर्वावलोकन है — नीचे वाला नया देखें।',
    busy: 'पिछला संदेश अभी चल रहा है — एक पल रुककर फिर भेजें।',
    posted: (v: string) => `दर्ज हो गया: वाउचर ${v}`,
    already: (v: string) => `यह पहले ही दर्ज है (वाउचर ${v}) — दोबारा कुछ नहीं जुड़ा।`,
    noVoice:
      'इस डिवाइस पर हिंदी आवाज़ नहीं मिली, इसलिए जवाब बोलकर नहीं सुनाए जा रहे (अंग्रेज़ी आवाज़ हिंदी ठीक से नहीं पढ़ती)। Windows में जोड़ें: Settings → Time & language → Speech → Add voices → हिंदी (भारत), फिर पेज दोबारा खोलें।',
  },
  en: {
    failed: 'No reply this time — please send again. Your conversation and entry are safe.',
    expired:
      'This conversation has ended (no message for 30 minutes). Nothing was recorded — start a new one.',
    stale: 'This preview is out of date — check the newer one below.',
    busy: 'Your last message is still being handled — send again in a moment.',
    posted: (v: string) => `Recorded: voucher ${v}`,
    already: (v: string) => `Already recorded (voucher ${v}) — nothing added again.`,
    noVoice:
      'No English voice is installed on this device, so replies are not spoken. Add one in your system’s speech settings, then reopen the page.',
  },
} as const;

const STORE = 'boltabiz.assistant';
const SETTINGS = 'boltabiz.assistant.settings';
const read = <T,>(storage: () => Storage, key: string, fallback: T): T => {
  try {
    const raw = storage().getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (storage: () => Storage, key: string, value: unknown) => {
  try {
    storage().setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the page still works, it just will not survive a refresh.
  }
};

export function AssistantPage() {
  const { t, lang: uiLang } = useI18n();
  const saved = read<{ conversationId?: string; lang?: SpeechLang; messages: Message[] }>(
    () => sessionStorage,
    STORE,
    { messages: [] },
  );
  const [conversationId, setConversationId] = useState<string | undefined>(saved.conversationId);
  const [messages, setMessages] = useState<Message[]>(saved.messages);
  /** The conversation's language (from the server): the page's own messages and speech follow it. */
  const [convLang, setConvLang] = useState<SpeechLang>(saved.lang ?? uiLang);
  /** Set when replies cannot be spoken: no voice for that language on this device. */
  const [noVoice, setNoVoice] = useState<SpeechLang | null>(null);
  const say = LOCAL[convLang];
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState(() => {
    const stored = read(() => localStorage, SETTINGS, {
      autoSend: true,
      speak: true,
      rate: DEFAULT_SPEECH_RATE,
    });
    // Older saved settings had no speed: they get the default.
    return { ...stored, rate: speechRate(stored.rate) };
  });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  /** Sends the box by itself once dictation pauses (when switched on). */
  const autoSenderRef = useRef<AutoSender | null>(null);
  const autoSender = {
    changed: (x: string) => autoSenderRef.current?.changed(x),
    cancel: () => autoSenderRef.current?.cancel(),
  };
  // The timer always sees the latest setting and send function.
  const autoEnabled = useEffectEvent(() => settings.autoSend);
  const autoSend = useEffectEvent((x: string) => send(x));
  useEffect(() => {
    const sender = createAutoSender({
      enabled: () => autoEnabled(),
      busy: () => busyRef.current,
      send: (x) => autoSend(x),
    });
    autoSenderRef.current = sender;
    return () => sender.cancel();
  }, []);
  const nextId = useRef(messages.reduce((m, x) => Math.max(m, x.id), 0) + 1);

  // Dictation always lands in the box: focus it on arrival and after every change.
  const focus = () => requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  useEffect(() => {
    write(() => sessionStorage, STORE, {
      conversationId,
      lang: convLang,
      messages: messages.slice(-60),
    });
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    focus();
  }, [conversationId, convLang, messages]);
  useEffect(() => write(() => localStorage, SETTINGS, settings), [settings]);
  useEffect(() => () => stopSpeaking(), []);

  const latest = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant' && (m.question || m.preview));
  const currentQuestion = latest?.role === 'assistant' ? (latest.question ?? null) : null;
  const currentPlanId = latest?.role === 'assistant' ? (latest.preview?.planId ?? null) : null;

  const add = (m: Draft) =>
    setMessages((list) => [...list, { ...m, id: nextId.current++ }].slice(-60));

  function show(reply: ChatReply, retry?: string) {
    setConversationId(reply.conversationId);
    setConvLang(reply.lang);
    if (reply.error) {
      add({
        role: 'assistant',
        text: '',
        error: { message: reply.error.message, ...(retry && { retry }) },
        question: reply.question,
        preview: reply.preview,
      });
      return;
    }
    add({
      role: 'assistant',
      text: reply.reply,
      question: reply.question,
      preview: reply.preview,
      posted: reply.posted,
    });
    if (settings.speak && reply.reply)
      // The speed chosen now applies to this reply; a reply already being spoken is not cut.
      void speak(reply.reply, reply.lang, settings.rate).then((r) =>
        setNoVoice(r === 'no-voice' ? reply.lang : null),
      );
  }

  function failed(e: unknown, retry?: string) {
    if (e instanceof ApiClientError && e.code === 'COMMAND_EXPIRED') {
      setConversationId(undefined);
      add({
        role: 'assistant',
        text: '',
        error: { message: say.expired, expired: true },
      });
      return;
    }
    if (e instanceof ApiClientError && e.code === 'CONFLICT') {
      add({
        role: 'assistant',
        text: '',
        error: { message: /out of date/.test(e.message) ? say.stale : say.busy },
      });
      return;
    }
    add({
      role: 'assistant',
      text: '',
      error: { message: say.failed, ...(retry && { retry }) },
    });
  }

  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
      focus();
    }
  }

  /** Sends one message. Empty text and a second send while one is on its way are ignored. */
  function send(raw: string, chip?: Chip) {
    const message = raw.trim();
    if (!shouldSend(message) || busyRef.current) return;
    autoSender.cancel();
    stopSpeaking();
    setText('');
    add({ role: 'user', text: message });
    void run(async () => {
      try {
        show(
          await chatApi.send({
            ...(conversationId && { conversationId }),
            uiLang,
            text: message,
            ...(chip &&
              currentQuestion && { chip: { questionKey: currentQuestion.key, optionId: chip.id } }),
          }),
          message,
        );
      } catch (e) {
        failed(e, message);
      }
    });
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };
  // Enter sends at once (Shift+Enter for a new line).
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(text);
    }
  };

  const confirm = (planId: string) =>
    conversationId &&
    void run(async () => {
      try {
        show(await chatApi.confirm(conversationId, planId));
      } catch (e) {
        failed(e);
      }
    });
  const cancel = () =>
    conversationId &&
    void run(async () => {
      try {
        show(await chatApi.cancel(conversationId));
      } catch (e) {
        failed(e);
      }
    });
  const restart = () => {
    stopSpeaking();
    autoSender.cancel();
    setConversationId(undefined);
    setMessages([]);
    setText('');
    setConvLang(uiLang);
    setNoVoice(null);
  };
  const toggle = (key: 'autoSend' | 'speak') => {
    if (key === 'speak') stopSpeaking();
    setSettings((s) => ({ ...s, [key]: !s[key] }));
    focus();
  };

  const examples = [t('assistant.example1'), t('assistant.example2'), t('assistant.example3')];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('assistant.title')}
        subtitle={t('assistant.subtitle')}
        icon="chat"
        actions={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoSend}
              onClick={() => toggle('autoSend')}
              className={chipClass(settings.autoSend)}
            >
              <Icon name="send" size={14} />
              {t('assistant.autoSend')}
            </button>
            {speechAvailable() && (
              <button
                type="button"
                role="switch"
                aria-checked={settings.speak}
                onClick={() => toggle('speak')}
                className={chipClass(settings.speak)}
              >
                <Icon name={settings.speak ? 'volume' : 'mute'} size={14} />
                {t(settings.speak ? 'assistant.speakOn' : 'assistant.speakOff')}
              </button>
            )}
            {speechAvailable() && settings.speak && (
              <label className={`${chipClass(false)} gap-1`}>
                <span>{t('assistant.speed')}</span>
                <select
                  value={settings.rate}
                  onChange={(e) => {
                    setSettings((s) => ({ ...s, rate: speechRate(Number(e.target.value)) }));
                    focus();
                  }}
                  className="bg-transparent font-semibold text-stone-800 outline-none"
                >
                  {SPEECH_RATES.map((r) => (
                    <option key={r} value={r}>
                      {r === 1 ? '1.0' : r}×
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" onClick={restart} className={chipClass(false)}>
              <Icon name="plus" size={14} />
              {t('assistant.newChat')}
            </button>
          </div>
        }
      />

      {noVoice && settings.speak && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900"
        >
          <Icon name="mute" size={16} className="mt-0.5 shrink-0" />
          {LOCAL[noVoice].noVoice}
        </p>
      )}

      <section aria-label={t('assistant.title')} aria-live="polite" className="flex flex-col gap-3">
        {messages.length === 0 && (
          <Card>
            <p className="text-sm text-stone-600">{t('assistant.empty')}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {examples.map((x) => (
                <button
                  key={x}
                  type="button"
                  onClick={() => send(x)}
                  className="bg-brand-50 text-brand-800 rounded-full px-3 py-1.5 text-left text-sm"
                >
                  {x}
                </button>
              ))}
            </div>
          </Card>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <p className="bg-brand-700 max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2 text-base whitespace-pre-wrap text-white">
                {m.text}
              </p>
            </div>
          ) : (
            <div key={m.id} className="flex flex-col items-start gap-2">
              {m.text && (
                <p className="max-w-[90%] rounded-2xl rounded-bl-md border border-stone-200 bg-white px-3.5 py-2 text-base whitespace-pre-wrap text-stone-900">
                  {m.text}
                </p>
              )}
              {m.error && (
                <div
                  role="alert"
                  className="flex max-w-[90%] flex-col gap-2 rounded-2xl border border-red-100 bg-red-50 px-3.5 py-2 text-sm text-red-800"
                >
                  <span>{m.error.message}</span>
                  <div className="flex flex-wrap gap-2">
                    {m.error.retry && (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => send(m.error!.retry!)}
                      >
                        {t('assistant.retry')}
                      </Button>
                    )}
                    {m.error.expired && (
                      <Button variant="secondary" onClick={restart}>
                        {t('assistant.newChat')}
                      </Button>
                    )}
                    <a
                      href={hrefFor('voice')}
                      className="text-brand-700 inline-flex items-center px-1 font-medium underline"
                    >
                      {t('assistant.voiceFallback')}
                    </a>
                  </div>
                </div>
              )}
              {m.preview && (
                <div className="w-full max-w-2xl">
                  <AssistantPreviewCard
                    kind={m.preview.kind}
                    view={m.preview.view}
                    canPost={m.preview.canPost}
                    current={m.preview.planId === currentPlanId}
                    busy={busy}
                    onConfirm={() => confirm(m.preview!.planId)}
                    onCancel={cancel}
                  />
                </div>
              )}
              {m.posted && (
                <div className="flex w-full max-w-2xl flex-col gap-2">
                  <p
                    role="status"
                    className="text-brand-800 flex items-center gap-2 text-sm font-semibold"
                  >
                    <Icon name="checkCircle" size={16} />
                    {(m.posted.replayed ? say.already : say.posted)(m.posted.vouchers.join(', '))}
                  </p>
                  <SaveSizes sizes={(m.posted.newSizes ?? []) as NewPackageSize[]} />
                </div>
              )}
              {m.question &&
                m.question.key === currentQuestion?.key &&
                m.question.chips.length > 0 && (
                  <div
                    className="flex flex-wrap gap-2"
                    role="group"
                    aria-label={t('assistant.answers')}
                  >
                    {m.question.chips.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        disabled={busy}
                        onClick={() => send(c.label, c)}
                        className="border-brand-200 text-brand-800 hover:bg-brand-50 rounded-full border bg-white px-3 py-1.5 text-sm font-semibold disabled:opacity-60"
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}
            </div>
          ),
        )}
        {busy && (
          <p className="flex items-center gap-2 text-sm text-stone-500" role="status">
            <span className="bg-brand-600 h-2 w-2 animate-pulse rounded-full" />
            {t('assistant.thinking')}
          </p>
        )}
        <div ref={endRef} />
      </section>

      <form
        onSubmit={submit}
        className="sticky bottom-16 z-10 -mx-4 bg-stone-50/95 px-4 pt-2 pb-3 backdrop-blur md:bottom-0"
      >
        <div className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-white p-2 shadow-lg">
          <label htmlFor="assistant-input" className="sr-only">
            {t('assistant.placeholder')}
          </label>
          <textarea
            id="assistant-input"
            ref={inputRef}
            autoFocus
            rows={2}
            value={text}
            maxLength={2000}
            placeholder={t('assistant.placeholder')}
            onChange={(e) => {
              setText(e.target.value);
              autoSender.changed(e.target.value);
            }}
            onKeyDown={onKeyDown}
            className="min-h-14 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-lg outline-none"
          />
          <Button
            type="submit"
            disabled={busy || !shouldSend(text)}
            aria-label={t('assistant.send')}
          >
            <Icon name="send" size={18} />
          </Button>
        </div>
        <p className="mt-1 px-2 text-xs text-stone-500">
          {t(settings.autoSend ? 'assistant.hintAuto' : 'assistant.hint')}
        </p>
      </form>
    </div>
  );
}

const chipClass = (on: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${
    on ? 'border-brand-200 bg-brand-50 text-brand-800' : 'border-stone-200 bg-white text-stone-600'
  }`;
