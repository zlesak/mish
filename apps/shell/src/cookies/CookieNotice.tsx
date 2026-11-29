import { useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { infoHref } from '../paths';
import { COOKIES_KEY, createStore, readPref, writePref } from '../prefs/storage';
import styles from './CookieNotice.module.css';

const seen = createStore<boolean>(() => readPref(COOKIES_KEY) === '1');

/**
 * Cookie information bar (#68): MISH uses only necessary cookies and storage, so this is information, not consent
 * (§ 89 (3) of Act 127/2005; #39): a text, a link to the cookies section and one button "Rozumím". Shown until the
 * user presses it; the choice is remembered in this browser. Not in the pre-rendered landing (server snapshot): the
 * build cannot know whether this visitor has seen it.
 */
export function CookieNotice() {
  const { t } = useTranslation('shell');
  const hidden = useSyncExternalStore(seen.subscribe, seen.get, () => true);
  if (hidden) return null;
  return (
    <section className={styles.bar} aria-label={t('cookies.label')}>
      <p className={styles.text}>
        {t('cookies.text')} <a href={infoHref('cookies')}>{t('cookies.more')}</a>
      </p>
      <button
        type="button"
        className={`${actions.button} ${styles.ok}`}
        onClick={() => {
          writePref(COOKIES_KEY, '1');
          seen.set(true);
        }}
      >
        {t('cookies.ok')}
      </button>
    </section>
  );
}
