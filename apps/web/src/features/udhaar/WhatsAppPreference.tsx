import { useState } from 'react';
import { patch } from '../../api/http';
import { Badge, Button, ErrorBanner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';

/** A customer's WhatsApp reminder preference. Anyone can record an opt-out; only the owner undoes it. */
export function WhatsAppPreference({
  partyId,
  optedOut,
  isOwner,
  onChanged,
}: {
  partyId: string;
  optedOut: boolean;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function save(optOut: boolean) {
    setBusy(true);
    setError(null);
    try {
      await patch(`/udhaar/whatsapp/parties/${partyId}`, {
        optOut,
        ...(optOut && reason.trim() && { reason: reason.trim() }),
      });
      setAsking(false);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      {optedOut ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="red">{t('whatsapp.optedOut')}</Badge>
          {isOwner && (
            <Button variant="ghost" disabled={busy} onClick={() => void save(false)}>
              {t('whatsapp.optBackIn')}
            </Button>
          )}
        </div>
      ) : asking ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-stone-500">
            {t('udhaar.reason')}
            <input
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button variant="danger" disabled={busy} onClick={() => void save(true)}>
            {t('whatsapp.confirmOptOut')}
          </Button>
          <Button variant="ghost" onClick={() => setAsking(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      ) : (
        <div>
          <Button variant="ghost" onClick={() => setAsking(true)}>
            {t('whatsapp.optOut')}
          </Button>
        </div>
      )}
      {error !== null && <ErrorBanner error={error} />}
    </div>
  );
}
