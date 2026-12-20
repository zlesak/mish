import type { ReactNode } from 'react';
import { I18nProvider } from 'react-aria-components';
import { defaultLanguage, pseudoLanguage, useTranslation } from '@mish/i18n';

/**
 * React Aria locale of a UI language (#491). `cs` and `en` are passed on as they are, the same locale the app's own
 * Intl formatting (@mish/i18n `formattersFor`) uses. The pseudo-locale `cs-XA` becomes `cs` for React Aria, as for
 * `<html lang>`, while @mish/i18n's Intl formatting keeps `cs-XA` (Intl resolves it to Czech data, so numbers and
 * dates look the same). React Aria would find the Czech strings for `cs-XA` too, but `XA` is a private-use region with
 * no regional data, so its calendar week would start on Sunday (the CLDR default) where the Czech one starts on Monday.
 */
export const ariaLocale = (language: string): string => (language === pseudoLanguage ? defaultLanguage : language);

export interface LocaleProviderProps {
  /** UI language (`cs`, `en`, `cs-XA`). */
  language: string;
  children?: ReactNode;
}

/**
 * React Aria's locale for everything inside: its own texts (the combobox button "Zobrazit doporučení", a popover's
 * "Odstranit", announcements) and its number, date and collation formats. Without it React Aria follows the browser's
 * `navigator.language`, so a Czech page in an English browser speaks English to a screen reader user.
 */
export function LocaleProvider({ language, children }: LocaleProviderProps) {
  return <I18nProvider locale={ariaLocale(language)}>{children}</I18nProvider>;
}

/**
 * {@link LocaleProvider} with the language of the page's i18next instance (the nearest `I18nextProvider`); it follows a
 * switch of the language (`i18n.changeLanguage`). The shell renders it once around the page, so every remote's React
 * Aria component speaks the app language whatever the browser's is.
 */
export function AppLocaleProvider({ children }: { children?: ReactNode }) {
  // No suspense: only the instance and its language are needed here, not a namespace's texts.
  const { i18n } = useTranslation(undefined, { useSuspense: false });
  return <LocaleProvider language={i18n.language || defaultLanguage}>{children}</LocaleProvider>;
}
