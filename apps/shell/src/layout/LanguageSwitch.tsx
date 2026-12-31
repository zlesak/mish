import { useAuth } from '@mish/auth';
import { useTranslation, type Language } from '@mish/i18n';
import { chooseLanguage } from '../prefs/language';
import styles from './HeaderActions.module.css';

/**
 * The visitor's switch of the language (NAV-020), for the header and the phone's sheet: it names the other language in
 * that language. A signed-in user has the choice in the profile; until it is known who is here, nobody is offered it.
 */
export function useLanguageSwitch() {
  const { t, i18n } = useTranslation('shell');
  const { state } = useAuth();
  if (state.status !== 'anonymous') return null;
  const other: Language = i18n.language === 'en' ? 'cs' : 'en';
  return {
    label: t('header.language', { language: other }),
    lang: other,
    toggle: () => void chooseLanguage(i18n, other),
  };
}

export function LanguageSwitch() {
  const language = useLanguageSwitch();
  if (!language) return null;
  return (
    <button type="button" className={styles.text} lang={language.lang} onClick={language.toggle}>
      {language.label}
    </button>
  );
}
