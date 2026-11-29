import { normalizeIndianMobile, whatsappLink } from '@boltabiz/shared';
import { useState } from 'react';
import { get, post, qs } from '../../api/http';
import { Button, ErrorBanner, pillClass, Spinner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

type Draft = {
  party: { id: string; name: string; phone: string | null };
  phone: { valid: true; display: string } | { valid: false; reason: 'MISSING' | 'INVALID' };
  optedOut: boolean;
  optOutReason: string | null;
  blockedReason: 'OPTED_OUT' | 'NO_PHONE' | 'INVALID_PHONE' | 'NOTHING_DUE' | null;
  lang: 'hi' | 'en';
  message: string;
  link: string | null;
};

/**
 * Prepares a WhatsApp payment reminder: the owner reviews and edits the message, then opens
 * WhatsApp's official click-to-chat link and sends it themselves. BoltaBiz records only
 * "prepared" or "WhatsApp opened" — it never sends, and never claims a message was delivered.
 */
export function WhatsAppComposer({
  partyId,
  billId,
  reminderId,
  onRecorded,
  onClose,
}: {
  partyId: string;
  billId?: string;
  reminderId?: string;
  onRecorded: () => void;
  onClose: () => void;
}) {
  const { t, lang: uiLang } = useI18n();
  const [lang, setLang] = useState<'hi' | 'en'>(uiLang);
  /** The owner's edits, tied to the draft they were made on (a new draft starts fresh). */
  const [edit, setEdit] = useState<{ base: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [recorded, setRecorded] = useState<'PREPARED' | 'OPENED' | null>(null);
  const state = useAsync(
    (signal) =>
      get<Draft>(`/udhaar/whatsapp/draft${qs({ partyId, billId, lang })}`, signal).then(
        (r) => r.data,
      ),
    [partyId, billId, lang],
  );
  const base = state.data?.message ?? '';
  const text = edit && edit.base === base ? edit.text : base;

  async function record(event: 'PREPARED' | 'OPENED') {
    setBusy(true);
    setError(null);
    try {
      await post('/udhaar/whatsapp/record', {
        partyId,
        event,
        message: text.trim(),
        ...(billId && { billId }),
        ...(reminderId && { reminderId }),
      });
      setRecorded(event);
      onRecorded();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (state.status === 'error') return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const d = state.data;
  const phone = normalizeIndianMobile(d.party.phone);
  const link =
    d.blockedReason === null && phone.ok && text.trim()
      ? whatsappLink(phone.waNumber, text.trim())
      : null;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-brand-100 bg-brand-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-stone-800">
          {t('whatsapp.title')} · {d.party.name}
          {d.phone.valid && (
            <span className="ml-1 font-normal text-stone-500">{d.phone.display}</span>
          )}
        </span>
        <div className="flex gap-1.5" role="radiogroup" aria-label={t('whatsapp.language')}>
          {(['hi', 'en'] as const).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={lang === l}
              className={pillClass(lang === l)}
              onClick={() => setLang(l)}
            >
              {l === 'hi' ? 'हिंदी' : 'English'}
            </button>
          ))}
        </div>
      </div>
      {d.blockedReason ? (
        <p className="rounded-lg bg-white p-3 text-sm text-stone-700" role="status">
          {t(`whatsapp.blocked.${d.blockedReason}`)}
          {d.blockedReason === 'OPTED_OUT' && d.optOutReason && ` (${d.optOutReason})`}
        </p>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-xs text-stone-500">
            {t('whatsapp.reviewEdit')}
            <textarea
              className="min-h-48 w-full rounded-xl border border-stone-300 bg-white p-3 text-sm text-stone-900"
              value={text}
              maxLength={2000}
              onChange={(e) => {
                setEdit({ base, text: e.target.value });
                setRecorded(null);
              }}
            />
          </label>
          <p className="text-xs text-stone-500">{t('whatsapp.note')}</p>
          {error !== null && <ErrorBanner error={error} />}
          {recorded && (
            <p className="text-sm text-brand-800" role="status">
              {t(recorded === 'OPENED' ? 'whatsapp.recordedOpened' : 'whatsapp.recordedPrepared')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {link && (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => void record('OPENED')}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-brand-700 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-800"
              >
                {t('whatsapp.open')}
              </a>
            )}
            <Button
              variant="secondary"
              disabled={busy || !text.trim()}
              onClick={() => void record('PREPARED')}
            >
              {t('whatsapp.savePrepared')}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void navigator.clipboard?.writeText(text.trim())}
            >
              {t('whatsapp.copy')}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </>
      )}
      {d.blockedReason && (
        <div>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      )}
    </div>
  );
}
