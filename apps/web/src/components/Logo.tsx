import { useI18n } from '../lib/i18n/useI18n';
import { Icon } from './icons';

/** The BoltaBiz mark: a green tile with a microphone, beside the name. */
export function Logo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const { t } = useI18n();
  const tile = size === 'lg' ? 'h-12 w-12 rounded-2xl' : 'h-9 w-9 rounded-xl';
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className={`bg-brand-700 inline-grid place-items-center text-white shadow-sm ${tile}`}>
        <Icon name="mic" size={size === 'lg' ? 26 : 20} />
      </span>
      <span
        className={`text-brand-800 font-bold tracking-tight ${size === 'lg' ? 'text-3xl' : 'text-lg'}`}
      >
        {t('app.name')}
      </span>
    </span>
  );
}
