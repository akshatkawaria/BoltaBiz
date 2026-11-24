import { useI18n } from '../../lib/i18n/useI18n';

/**
 * How dictation reaches BoltaBiz: Wispr Flow is a system-wide dictation app that types into
 * whichever text field has focus. There is no Wispr SDK or API involved, and BoltaBiz never
 * accesses the microphone. Exact hotkeys are configured in the Flow app, so we point there
 * instead of hard-coding them.
 */
export function WisprGuide() {
  const { t } = useI18n();
  const steps = [
    'guide.step1',
    'guide.step2',
    'guide.step3',
    'guide.step4',
    'guide.step5',
  ] as const;
  return (
    <details open className="group rounded-xl border border-brand-50 bg-brand-50/60 p-4">
      <summary className="cursor-pointer text-sm font-semibold text-brand-900 marker:text-brand-700">
        {t('guide.title')}
      </summary>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-stone-700">
        {steps.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ol>
      <p className="mt-3 text-sm text-stone-700">{t('guide.tip')}</p>
      <p className="mt-2 text-xs text-stone-500">{t('guide.privacy')}</p>
    </details>
  );
}
