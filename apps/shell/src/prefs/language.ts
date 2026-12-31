import { isUiLanguage, languages, type I18n, type Language, type UiLanguage } from '@mish/i18n';
import { LANGUAGE_KEY, readPref, writePref } from './storage';

/** Languages offered in the profile (#62, #109); `cs-XA` is for tests only and is accepted when stored, not offered. */
export const offeredLanguages: readonly Language[] = languages;

/** The remembered UI language, if any (bootstrap passes it to createI18n). */
export function storedLanguage(): UiLanguage | undefined {
  const saved = readPref(LANGUAGE_KEY);
  return isUiLanguage(saved) ? saved : undefined;
}

/** Switches the page's language (catalogs load lazily) and remembers it in this browser. */
export async function chooseLanguage(i18n: I18n, language: Language): Promise<void> {
  writePref(LANGUAGE_KEY, language);
  await i18n.changeLanguage(language);
}

/**
 * The language to ask the sign-in page for: the page's, or before its texts are there the remembered one. Czech where
 * nothing was chosen, whatever the browser asks for.
 */
export function signInLanguage(i18n: I18n | undefined): Language {
  return (i18n?.language ?? storedLanguage()) === 'en' ? 'en' : 'cs';
}
