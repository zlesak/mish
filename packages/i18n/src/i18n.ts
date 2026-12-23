import i18next, { type i18n } from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
import { catalogBackend } from './catalog';
import { watchCatalogs } from './failures';
import { defaultLanguage, pseudoLanguage, uiLanguages, type UiLanguage } from './languages';

/** Namespaces the shell loads at start; a remote's own namespace is loaded when it calls `useTranslation('<ns>')`. */
export const platformNamespaces = ['common', 'errors'] as const;

export interface CreateI18nOptions {
  /** UI language; v1 runs in `cs` (ADR 0004 R11), `cs-XA` is the pseudo-locale for tests. */
  language?: UiLanguage;
  /** Extra namespaces to load before the promise resolves (e.g. the remote under test). */
  namespaces?: readonly string[];
}

/**
 * Creates and initialises the one i18next instance of the page (the shell does it once; @mish/i18n is an MF singleton,
 * MF-01, so every remote's `useTranslation` reaches the same instance through react-i18next). Messages are ICU
 * MessageFormat (R12): `{count, plural, one {# bod} few {# body} other {# bodů}}`.
 */
export async function createI18n({
  language = defaultLanguage,
  namespaces = [],
}: CreateI18nOptions = {}): Promise<i18n> {
  const instance = i18next.createInstance();
  instance.on('languageChanged', (lng) => {
    if (typeof document !== 'undefined') document.documentElement.lang = lng === pseudoLanguage ? defaultLanguage : lng;
  });
  // Before init: the first catalogues may be the ones that do not arrive.
  watchCatalogs(instance);
  await instance
    .use(ICU)
    .use(catalogBackend)
    .use(initReactI18next)
    .init({
      lng: language,
      supportedLngs: [...uiLanguages],
      // cs is complete; only `cs-XA` → cs, never a region guess such as `en-GB` → en.
      fallbackLng: defaultLanguage,
      load: 'currentOnly',
      ns: [...platformNamespaces, ...namespaces],
      defaultNS: 'common',
      returnNull: false,
      returnEmptyString: false,
      // React escapes; ICU has no {{ }} interpolation.
      interpolation: { escapeValue: false },
      // 'added': what a retry brings in replaces the keys on screen (failures.ts).
      react: { useSuspense: true, bindI18nStore: 'added' },
    });
  return instance;
}
