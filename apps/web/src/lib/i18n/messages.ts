// Hindi is the primary language; English must define exactly the same keys.

export const hi = {
  'app.name': 'बोलताबिज़',
  'app.tagline': 'स्टॉक बोलिए, हिसाब मिलाइए।',
  'lang.toggle': 'English',
  'lang.toggleLabel': 'भाषा बदलें',
  'status.title': 'सिस्टम स्थिति',
  'status.checking': 'जाँच हो रही है…',
  'status.api': 'सर्वर',
  'status.database': 'डेटाबेस',
  'status.up': 'चालू',
  'status.down': 'बंद',
  'status.unreachable': 'सर्वर से संपर्क नहीं हो पाया',
  'status.retry': 'फिर से जाँचें',
  'phase0.note': 'सेटअप पूरा। अगला कदम: माल, गोदाम और इकाइयाँ।',
} as const;

export type MessageKey = keyof typeof hi;
export type Messages = Record<MessageKey, string>;

export const en: Messages = {
  'app.name': 'BoltaBiz',
  'app.tagline': 'Speak your stock. Reconcile your business.',
  'lang.toggle': 'हिन्दी',
  'lang.toggleLabel': 'Change language',
  'status.title': 'System status',
  'status.checking': 'Checking…',
  'status.api': 'Server',
  'status.database': 'Database',
  'status.up': 'Up',
  'status.down': 'Down',
  'status.unreachable': 'Could not reach the server',
  'status.retry': 'Check again',
  'phase0.note': 'Setup complete. Next: items, godowns and units.',
};

export const LANGUAGES = ['hi', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export const messages: Record<Language, Messages> = { hi, en };

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}
