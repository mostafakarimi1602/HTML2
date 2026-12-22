import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { APP_CONFIG } from '../config/app';
import { getDirection, translations } from '../translations';
import type { TranslationSchema } from '../translations/en';
import type { Language } from '../types';

interface LanguageContextValue {
  language: Language;
  dir: 'ltr' | 'rtl';
  isRtl: boolean;
  t: TranslationSchema;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function getInitialLanguage(): Language {
  try {
    const saved = localStorage.getItem(APP_CONFIG.storageKeys.language);
    return saved === 'fa' ? 'fa' : 'en';
  } catch {
    return 'en';
  }
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(getInitialLanguage);
  const dir = getDirection(language);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = language;
    root.dir = dir;
    try {
      localStorage.setItem(APP_CONFIG.storageKeys.language, language);
    } catch {
      // Ignore
    }
  }, [language, dir]);

  const setLanguage = (next: Language) => setLanguageState(next);
  const toggleLanguage = () => setLanguageState((prev) => (prev === 'en' ? 'fa' : 'en'));

  return (
    <LanguageContext.Provider
      value={{
        language,
        dir,
        isRtl: dir === 'rtl',
        t: translations[language],
        setLanguage,
        toggleLanguage,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used inside LanguageProvider');
  return ctx;
}
