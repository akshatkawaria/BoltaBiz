// Display formatting only. All amounts are calculated by the API; the UI never does
// business arithmetic. Decimal strings are formatted without converting to floating point.

/** Indian digit grouping (1,23,45,678) for a non-negative integer string. */
function groupIndian(int: string): string {
  if (int.length <= 3) return int;
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

function split(value: string): { negative: boolean; int: string; frac: string } {
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const [int = '0', frac = ''] = trimmed.replace(/^[-+]/, '').split('.');
  return { negative, int: int.replace(/^0+(?=\d)/, '') || '0', frac };
}

/** "105000.00" → "₹1,05,000"; "1450.50" → "₹1,450.50". */
export function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const { negative, int, frac } = split(value);
  const paise = frac.padEnd(2, '0').slice(0, 2);
  const body = `₹${groupIndian(int)}${paise === '00' ? '' : `.${paise}`}`;
  return negative && (int !== '0' || paise !== '00') ? `−${body}` : body;
}

/** "2500.000" → "2,500"; "12.500" → "12.5". */
export function formatQty(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const { negative, int, frac } = split(value);
  const f = frac.replace(/0+$/, '');
  const body = `${groupIndian(int)}${f ? `.${f}` : ''}`;
  return negative && (int !== '0' || f) ? `−${body}` : body;
}

/** Absolute value of a decimal string, for "owes ₹X" style labels. */
export const abs = (value: string): string => value.replace(/^-/, '');

export const isNegative = (value: string): boolean =>
  /^-/.test(value) && !/^-0*(\.0+)?$/.test(value);

export function formatDateTime(iso: string, lang: 'hi' | 'en'): string {
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

/** A fresh Idempotency-Key for one confirmation. Reused on retry so nothing posts twice. */
export function newIdempotencyKey(): string {
  return `web-${crypto.randomUUID()}`;
}

/** Whole bags and the rest in the base unit, as the API gives them (never "17.25 bori"). */
export type Packages = { whole: string; rest: string; restUnit?: string } | null | undefined;

/**
 * A quantity in a unit, for display. Bags (bori, katta) are whole: "17 bori + 10 kg", never
 * "17.25 bori"; weights (kg, quintal) show as plain numbers. `signed` prefixes + for gains.
 */
export function formatInUnit(
  quantity: string | null | undefined,
  unit: string,
  packages?: Packages,
  opts: { signed?: boolean } = {},
): string {
  if (!packages) {
    const value = formatQty(quantity);
    const plus = opts.signed && !value.startsWith('−') && value !== '0' ? '+' : '';
    return `${plus}${value} ${unit}`.trim();
  }
  const negative = packages.whole.startsWith('-') || packages.rest.startsWith('-');
  const whole = abs(packages.whole);
  const rest = abs(packages.rest);
  const parts: string[] = [];
  if (whole !== '0') parts.push(`${formatQty(whole)} ${unit}`);
  if (!/^0(\.0+)?$/.test(rest)) parts.push(`${formatQty(rest)} ${packages.restUnit ?? ''}`.trim());
  if (parts.length === 0) return `0 ${unit}`;
  const body = parts.join(negative ? ' − ' : ' + ');
  return negative ? `−${body}` : opts.signed ? `+${body}` : body;
}
