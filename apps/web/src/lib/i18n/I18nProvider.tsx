import { createContext, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { interpolate, isLanguage, messages, type Language, type MessageKey } from './messages';

const STORAGE_KEY = 'boltabiz.lang';
const DEFAULT_LANGUAGE: Language = 'hi';

type I18nContextValue = {
  lang: Language;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  toggle: () => void;
};

export const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLanguage(): Language {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Language>(readStoredLanguage);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // Storage unavailable (private mode); the choice simply isn't remembered.
    }
  }, [lang]);

  const toggle = useCallback(() => setLang((current) => (current === 'hi' ? 'en' : 'hi')), []);

  const value = useMemo<I18nContextValue>(
    () => ({ lang, toggle, t: (key, vars) => interpolate(messages[lang][key], vars) }),
    [lang, toggle],
  );

  return <I18nContext value={value}>{children}</I18nContext>;
}
