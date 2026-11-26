import React, { createContext, useContext, useMemo } from 'react';
import { coreMessages } from './coreMessages.js';
import { uiMessages } from './uiMessages.js';

export const LANGUAGE_STORAGE_KEY = 'vocalis_language_v1';

const messages = {
  es: { ...coreMessages.es, ...uiMessages.es },
  en: { ...coreMessages.en, ...uiMessages.en },
};

export function normalizeAppLang(lang) {
  return String(lang || '').trim().toLowerCase().startsWith('en') ? 'en' : 'es';
}

export function appLangToLocale(lang) {
  return normalizeAppLang(lang) === 'en' ? 'en-US' : 'es-ES';
}

export function t(lang, key, params = {}) {
  const normalized = normalizeAppLang(lang);
  const template = messages[normalized]?.[key] ?? messages.es?.[key] ?? key;
  if (!params || typeof template !== 'string') return template;
  return template.replace(/\{(\w+)\}/g, (_, name) => (
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`
  ));
}

const I18nContext = createContext({
  lang: 'es',
  locale: 'es-ES',
  isEnglish: false,
  setAppLang: () => {},
  t: (key, params) => t('es', key, params),
});

export function LanguageProvider({ lang = 'es', onChangeLang = () => {}, children }) {
  const normalized = normalizeAppLang(lang);
  const value = useMemo(() => ({
    lang: normalized,
    locale: appLangToLocale(normalized),
    isEnglish: normalized === 'en',
    setAppLang: (nextLang) => onChangeLang(normalizeAppLang(nextLang)),
    t: (key, params) => t(normalized, key, params),
  }), [normalized, onChangeLang]);

  return React.createElement(I18nContext.Provider, { value }, children);
}

export function useI18n() {
  return useContext(I18nContext);
}
