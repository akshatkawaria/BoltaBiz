import { z } from 'zod';
import { idSchema } from './inputs.js';
import { UDHAAR_SIDES } from './udhaar.js';

/**
 * WhatsApp reminder *preparation*: BoltaBiz drafts a polite message and builds WhatsApp's
 * official click-to-chat link (https://wa.me/<number>?text=…). The owner reviews, edits and
 * sends it from their own WhatsApp. Nothing is sent by BoltaBiz, so nothing is ever reported as
 * "sent" or "delivered" — only "prepared" or "WhatsApp opened".
 */

export type PhoneCheck =
  | {
      ok: true;
      /** Country code + number, digits only, as wa.me expects. */ waNumber: string;
      display: string;
    }
  | { ok: false; reason: 'MISSING' | 'INVALID' };

/**
 * Indian mobile numbers only (10 digits starting 6–9), written as 98765 43210, 098765…, 91…,
 * +91…, with spaces, dashes or brackets. Landlines and other countries are rejected rather than
 * guessed, so a link never opens a chat with the wrong person.
 */
export function normalizeIndianMobile(raw: string | null | undefined): PhoneCheck {
  if (!raw || !raw.trim()) return { ok: false, reason: 'MISSING' };
  if (/[^\d\s()+-]/.test(raw)) return { ok: false, reason: 'INVALID' };
  let digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) {
    if (!digits.startsWith('91')) return { ok: false, reason: 'INVALID' };
    digits = digits.slice(2);
  } else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return { ok: false, reason: 'INVALID' };
  return {
    ok: true,
    waNumber: `91${digits}`,
    display: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`,
  };
}

/** WhatsApp's official click-to-chat link. */
export const whatsappLink = (waNumber: string, text: string) =>
  `https://wa.me/${waNumber}?text=${encodeURIComponent(text)}`;

/** ₹ with Indian digit grouping: 1234567.5 → ₹12,34,567.50; whole rupees without paise. */
export function formatRupees(amount: string): string {
  const [rawInt = '0', frac = '00'] = amount.replace(/^-/, '').split('.');
  const int = rawInt.replace(/^0+(?=\d)/, '');
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  const grouped = rest ? `${rest},${last3}` : last3;
  const paise = frac.padEnd(2, '0').slice(0, 2);
  return `₹${grouped}${paise === '00' ? '' : `.${paise}`}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: [
    'जनवरी',
    'फ़रवरी',
    'मार्च',
    'अप्रैल',
    'मई',
    'जून',
    'जुलाई',
    'अगस्त',
    'सितंबर',
    'अक्टूबर',
    'नवंबर',
    'दिसंबर',
  ],
} as const;

/** "2026-11-26" → "26 Nov 2026" / "26 नवंबर 2026". */
export function formatCalendarDate(date: string, lang: 'hi' | 'en'): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[lang][(m ?? 1) - 1]} ${y}`;
}

export type ReminderMessageInput = {
  lang: 'hi' | 'en';
  businessName: string;
  partyName: string;
  /** The bills the reminder is about (open, receivable). */
  bills: { voucherNo: number; outstanding: string; dueDate: string | null }[];
  /** What the customer owes in all (after any advance). */
  totalOutstanding: string;
};

/** A polite payment reminder in Hindi or English. The owner can edit it before sending. */
export function buildReminderMessage(m: ReminderMessageInput): string {
  const due = (d: string | null) =>
    d
      ? m.lang === 'hi'
        ? `देय तारीख: ${formatCalendarDate(d, 'hi')}`
        : `due on ${formatCalendarDate(d, 'en')}`
      : m.lang === 'hi'
        ? 'देय तारीख तय नहीं'
        : 'due date not set';
  const total = formatRupees(m.totalOutstanding);
  if (m.lang === 'hi') {
    const lines = [`नमस्ते ${m.partyName} जी,`, '', `${m.businessName} की ओर से एक विनम्र याद।`];
    const [only] = m.bills;
    if (m.bills.length === 1 && only) {
      lines.push(
        `बिल #${only.voucherNo} (${due(only.dueDate)}) का ${formatRupees(only.outstanding)} बाकी है।`,
      );
      if (only.outstanding !== m.totalOutstanding) lines.push(`आपका कुल बाकी ${total} है।`);
    } else {
      lines.push(`आपका कुल बाकी ${total} है:`);
      for (const b of m.bills)
        lines.push(`• बिल #${b.voucherNo}: ${formatRupees(b.outstanding)} (${due(b.dueDate)})`);
    }
    lines.push(
      '',
      'कृपया अपनी सुविधा अनुसार भुगतान कर दें। अगर आप भुगतान कर चुके हैं, तो कृपया इस संदेश को अनदेखा करें।',
      '',
      'धन्यवाद,',
      m.businessName,
    );
    return lines.join('\n');
  }
  const lines = [`Namaste ${m.partyName} ji,`, '', `A gentle reminder from ${m.businessName}.`];
  const [only] = m.bills;
  if (m.bills.length === 1 && only) {
    lines.push(
      `${formatRupees(only.outstanding)} is pending on bill #${only.voucherNo} (${due(only.dueDate)}).`,
    );
    if (only.outstanding !== m.totalOutstanding)
      lines.push(`Your total pending amount is ${total}.`);
  } else {
    lines.push(`Your total pending amount is ${total}:`);
    for (const b of m.bills)
      lines.push(`• Bill #${b.voucherNo}: ${formatRupees(b.outstanding)} (${due(b.dueDate)})`);
  }
  lines.push(
    '',
    'Kindly make the payment at your convenience. If you have already paid, please ignore this message.',
    '',
    'Thank you,',
    m.businessName,
  );
  return lines.join('\n');
}

export const whatsappDraftQuerySchema = z.object({
  partyId: idSchema,
  billId: idSchema.optional(),
  lang: z.enum(['hi', 'en']).default('hi'),
});

/** Records only what BoltaBiz can know: a message was prepared, or WhatsApp was opened with it. */
export const whatsappRecordSchema = z.object({
  partyId: idSchema,
  side: z.enum(UDHAAR_SIDES).default('RECEIVABLE'),
  billId: idSchema.optional(),
  reminderId: idSchema.optional(),
  event: z.enum(['PREPARED', 'OPENED']),
  message: z.string().trim().min(1).max(2000),
});

/**
 * The party's WhatsApp preference: opt out (stop reminders) or record consent (opt in) for
 * business-initiated messages.
 */
export const whatsappPreferenceSchema = z
  .object({
    optOut: z.boolean().optional(),
    optIn: z.boolean().optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.optOut !== undefined || v.optIn !== undefined, 'Nothing to change');
