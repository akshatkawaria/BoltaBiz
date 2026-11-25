import { Icon } from '../../components/icons';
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
    <details
      open
      className="group border-brand-100 bg-brand-50/60 rounded-[var(--radius-card)] border p-4"
    >
      <summary className="text-brand-900 marker:text-brand-700 flex cursor-pointer list-none items-center gap-2 text-sm font-semibold">
        <Icon name="info" size={18} className="text-brand-700" />
        <span className="flex-1">{t('guide.title')}</span>
        <span aria-hidden className="text-brand-700 transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <ol className="mt-3 grid gap-2 text-sm text-stone-700 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((key, i) => (
          <li key={key} className="flex gap-2.5 rounded-xl bg-white/80 p-2.5">
            <span
              aria-hidden
              className="bg-brand-700 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-bold text-white"
            >
              {i + 1}
            </span>
            <span>{t(key)}</span>
          </li>
        ))}
      </ol>
      <p className="mt-3 flex items-start gap-2 text-sm text-stone-700">
        <Icon name="sparkle" size={16} className="text-peach-700 mt-0.5 shrink-0" />
        {t('guide.tip')}
      </p>
      <p className="mt-2 flex items-start gap-2 text-xs text-stone-500">
        <Icon name="lock" size={14} className="mt-0.5 shrink-0" />
        {t('guide.privacy')}
      </p>
    </details>
  );
}
