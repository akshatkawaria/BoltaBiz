import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ApiClientError } from '../api/client';
import type { TxnType } from '../api/types';
import { useI18n } from '../lib/i18n/useI18n';
import { Icon, type IconName } from './icons';

// Presentation building blocks. Mostly white surfaces; colour only as small accents.

export type Tone = 'stone' | 'green' | 'red' | 'amber' | 'brand' | 'blue' | 'peach';

const CHIP: Record<Tone, string> = {
  stone: 'bg-stone-100 text-stone-600',
  green: 'bg-brand-50 text-brand-700',
  brand: 'bg-brand-50 text-brand-700',
  red: 'bg-red-50 text-red-700',
  amber: 'bg-peach-50 text-peach-700',
  peach: 'bg-peach-50 text-peach-700',
  blue: 'bg-sky-50 text-sky-700',
};

/** A soft, round icon tile used beside headings, stats and list rows. */
export function IconChip({
  name,
  tone = 'brand',
  size = 'md',
}: {
  name: IconName;
  tone?: Tone;
  size?: 'sm' | 'md' | 'lg';
}) {
  const box = { sm: 'h-8 w-8 rounded-lg', md: 'h-10 w-10 rounded-xl', lg: 'h-14 w-14 rounded-2xl' }[
    size
  ];
  const icon = { sm: 16, md: 20, lg: 28 }[size];
  return (
    <span className={`inline-grid shrink-0 place-items-center ${box} ${CHIP[tone]}`}>
      <Icon name={name} size={icon} />
    </span>
  );
}

export function Card({
  title,
  icon,
  iconTone = 'brand',
  actions,
  children,
  className = '',
}: {
  title?: ReactNode;
  icon?: IconName;
  iconTone?: Tone;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-[var(--radius-card)] border border-stone-200/80 bg-white p-4 shadow-[var(--shadow-card)] sm:p-5 ${className}`}
    >
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && (
            <h2 className="flex items-center gap-2.5 text-base font-semibold text-stone-900">
              {icon && <IconChip name={icon} tone={iconTone} size="sm" />}
              {title}
            </h2>
          )}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Page title with an optional icon, subtitle and actions. */
export function PageHeader({
  title,
  subtitle,
  icon,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: IconName;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        {icon && <IconChip name={icon} tone="brand" />}
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-stone-900 sm:text-2xl">
            {title}
          </h1>
          {subtitle && <p className="text-sm text-stone-500">{subtitle}</p>}
        </div>
      </div>
      {actions}
    </div>
  );
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-brand-700 text-white shadow-sm hover:bg-brand-800 active:bg-brand-900 disabled:bg-stone-300 disabled:shadow-none',
  secondary:
    'border border-stone-300 bg-white text-stone-800 hover:border-stone-400 hover:bg-stone-50 disabled:text-stone-400',
  ghost: 'text-brand-700 hover:bg-brand-50 disabled:text-stone-400',
  danger: 'border border-red-100 bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-60',
};

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors duration-150 disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

const BADGE: Record<Tone, string> = {
  stone: 'bg-stone-100 text-stone-700',
  green: 'bg-brand-50 text-brand-800',
  brand: 'bg-brand-50 text-brand-800',
  red: 'bg-red-50 text-red-700',
  amber: 'bg-peach-50 text-peach-700',
  peach: 'bg-peach-50 text-peach-700',
  blue: 'bg-sky-50 text-sky-700',
};

export function Badge({ tone = 'stone', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE[tone]}`}
    >
      {children}
    </span>
  );
}

/** Colour and icon for each transaction type, used in lists and previews. */
export const TXN_STYLE: Record<TxnType, { icon: IconName; tone: Tone }> = {
  SALE: { icon: 'bag', tone: 'green' },
  PURCHASE: { icon: 'truck', tone: 'blue' },
  PAYMENT_IN: { icon: 'arrowIn', tone: 'green' },
  PAYMENT_OUT: { icon: 'arrowOut', tone: 'peach' },
  STOCK_TRANSFER: { icon: 'transfer', tone: 'blue' },
  OPENING_STOCK: { icon: 'flag', tone: 'stone' },
  OPENING_BALANCE: { icon: 'flag', tone: 'stone' },
  STOCK_ADJUSTMENT: { icon: 'clipboard', tone: 'peach' },
};

export function Spinner({ label }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2.5 text-sm text-stone-600">
      <span
        className="border-brand-600 h-5 w-5 animate-spin rounded-full border-2 border-t-transparent"
        aria-hidden
      />
      {label}
    </div>
  );
}

export function EmptyState({ icon = 'info', children }: { icon?: IconName; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-stone-50 px-4 py-5 text-sm text-stone-500">
      <Icon name={icon} size={18} className="text-stone-400" />
      {children}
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
    else if (error.code === 'AI_UNAVAILABLE')
      message =
        (error.details as { reason?: string } | undefined)?.reason === 'AI_NOT_CONFIGURED'
          ? t('voice.aiNotConfigured')
          : t('voice.aiUnavailable');
    else if (error.code === 'RATE_LIMITED') message = t('voice.aiBusy');
    else message = error.message;
    detail = error.code;
    if (Array.isArray(error.details)) {
      fields = (error.details as { path?: string; message?: string }[])
        .filter((d) => d.message)
        .map((d) => (d.path ? `${d.path}: ${d.message}` : String(d.message)));
    }
  } else if (error instanceof Error && error.message) {
    message = error.message;
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-800"
    >
      <span className="flex items-start gap-2.5">
        <Icon name="alert" size={18} className="mt-0.5 text-red-700" />
        <span>
          {message}
          {detail && <span className="ml-2 text-xs text-red-700/70">({detail})</span>}
          {fields.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {fields.slice(0, 6).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </span>
      </span>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

/** A figure with a label; an icon and tone add a small colour accent. */
export function Stat({
  label,
  value,
  hint,
  icon,
  tone = 'brand',
  emphasis,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: IconName;
  tone?: Tone;
  /** Tints the whole card (used for the two udhaar totals). */
  emphasis?: 'green' | 'red';
}) {
  const shell =
    emphasis === 'green'
      ? 'border-brand-100 bg-brand-50/60'
      : emphasis === 'red'
        ? 'border-red-100 bg-red-50/60'
        : 'border-stone-200/80 bg-white';
  const valueColour =
    emphasis === 'green'
      ? 'text-brand-800'
      : emphasis === 'red'
        ? 'text-red-700'
        : 'text-stone-900';
  return (
    <div
      className={`flex items-start gap-3 rounded-[var(--radius-card)] border p-4 shadow-[var(--shadow-card)] ${shell}`}
    >
      {icon && <IconChip name={icon} tone={tone} />}
      <div className="min-w-0">
        <div className="text-sm text-stone-500">{label}</div>
        <div className={`mt-0.5 text-2xl font-bold tracking-tight tabular-nums ${valueColour}`}>
          {value}
        </div>
        {hint && <div className="mt-1 text-xs leading-relaxed text-stone-500">{hint}</div>}
      </div>
    </div>
  );
}

/** Horizontal scrolling wrapper so tables never widen the page on phones. */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="-mx-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5">{children}</div>;
}

export const th =
  'whitespace-nowrap border-b border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-stone-500 first:rounded-l-lg last:rounded-r-lg';
export const td = 'whitespace-nowrap px-3 py-3 text-sm text-stone-800';
export const tdNum = `${td} text-right tabular-nums`;

/** Rounded filter button (godowns, transaction types): soft green when active. */
export const pillClass = (active: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors duration-150 ${
    active
      ? 'border-brand-200 bg-brand-50 text-brand-800'
      : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300 hover:text-stone-900'
  }`;

/** Initials in a soft circle, for parties and people. */
export function Avatar({ name, tone = 'stone' }: { name: string; tone?: Tone }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return (
    <span
      aria-hidden
      className={`inline-grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-bold ${CHIP[tone]}`}
    >
      {initials}
    </span>
  );
}
