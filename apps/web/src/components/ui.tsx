import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ApiClientError } from '../api/client';
import { useI18n } from '../lib/i18n/useI18n';

export function Card({
  title,
  actions,
  children,
  className = '',
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-stone-200 bg-white p-4 shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-base font-semibold text-stone-800">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-700 text-white hover:bg-brand-900 disabled:bg-stone-300',
  secondary:
    'border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 disabled:text-stone-400',
  ghost: 'text-brand-700 hover:bg-brand-50 disabled:text-stone-400',
  danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50',
};

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

export function Badge({
  tone = 'stone',
  children,
}: {
  tone?: 'stone' | 'green' | 'red' | 'amber' | 'brand';
  children: ReactNode;
}) {
  const tones = {
    stone: 'bg-stone-100 text-stone-700',
    green: 'bg-green-100 text-green-800',
    red: 'bg-red-100 text-red-800',
    amber: 'bg-amber-100 text-amber-900',
    brand: 'bg-brand-50 text-brand-900',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-stone-600">
      <span
        className="border-brand-600 h-4 w-4 animate-spin rounded-full border-2 border-t-transparent"
        aria-hidden
      />
      {label}
    </div>
  );
}

/** Shows an API error in the current language where we have a translation. */
export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useI18n();
  let message = t('common.errorGeneric');
  let detail: string | undefined;
  let fields: string[] = [];
  if (error instanceof ApiClientError) {
    if (error.code === 'NETWORK_ERROR') message = t('common.errorNetwork');
    else if (error.code === 'AI_UNAVAILABLE') message = t('voice.aiUnavailable');
    else if (error.code === 'RATE_LIMITED') message = t('voice.aiBusy');
    else message = error.message;
    detail = error.code;
    if (Array.isArray(error.details)) {
      fields = (error.details as { path?: string; message?: string }[])
        .filter((d) => d.message)
        .map((d) => (d.path ? `${d.path}: ${d.message}` : String(d.message)));
    }
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
    >
      <span>
        {message}
        {detail && <span className="ml-2 text-xs text-red-600">({detail})</span>}
        {fields.length > 0 && (
          <ul className="mt-1 list-disc pl-5 text-xs">
            {fields.slice(0, 6).map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        )}
      </span>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="text-sm text-stone-600">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-stone-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-stone-500">{hint}</div>}
    </div>
  );
}

/** Horizontal scrolling wrapper so tables never widen the page on phones. */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="-mx-4 overflow-x-auto px-4">{children}</div>;
}

export const th =
  'whitespace-nowrap px-2 py-2 text-left text-xs font-medium uppercase tracking-wide text-stone-500';
export const td = 'whitespace-nowrap px-2 py-2 text-sm text-stone-800';
export const tdNum = `${td} text-right tabular-nums`;
