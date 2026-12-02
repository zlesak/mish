import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { infoHref } from '../paths';
import { COOKIES_KEY, createStore, readPref, writePref } from '../prefs/storage';
import styles from './CookieNotice.module.css';

const seen = createStore<boolean>(() => readPref(COOKIES_KEY) === '1');

/** Longest the bar waits for the web fonts before it shows anyway. */
const FONTS_WAIT_MS = 3000;

/**
 * True once the web fonts are loaded (or after FONTS_WAIT_MS, or where there is no font loading API). The bar is a
 * fixed element in the viewport: shown earlier, its text would re-wrap when the fonts swap in and the bar would grow
 * upwards (a layout shift, CLS). It is not in the pre-rendered page, so it appears after hydration either way.
 */
function useFontsReady(): boolean {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  const [ready, setReady] = useState(() => !fonts || fonts.status === 'loaded');
  useEffect(() => {
    if (ready || !fonts) return undefined;
    const done = () => setReady(true);
    void fonts.ready.then(done, done);
    const timer = setTimeout(done, FONTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ready, fonts]);
  return ready;
}

const HEIGHT_VAR = '--mish-cookie-bar-height';

/**
 * While the bar is shown, the page reserves its height at the bottom (CSS in the module keyed on
 * `html[data-cookie-bar]`: padding-block-end and scroll-padding-block-end, so a focused element is scrolled clear of
 * the fixed bar, WCAG 2.4.11). The height is tracked with a ResizeObserver (the text wraps at 320 px).
 */
function useReserveSpace(ref: React.RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    const root = document.documentElement;
    const apply = () => root.style.setProperty(HEIGHT_VAR, `${el.offsetHeight}px`);
    apply();
    root.dataset['cookieBar'] = '';
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(apply);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      delete root.dataset['cookieBar'];
      root.style.removeProperty(HEIGHT_VAR);
    };
  }, [ref, active]);
}

/**
 * Cookie information bar (#68): MISH uses only necessary cookies and storage, so this is information, not consent
 * (§ 89 (3) of Act 127/2005; #39): a text, a link to the cookies section and one button "Rozumím". Shown until the
 * user presses it; the choice is remembered in this browser. Not in the pre-rendered landing (server snapshot): the
 * build cannot know whether this visitor has seen it.
 */
export function CookieNotice() {
  const { t } = useTranslation('shell');
  const acknowledged = useSyncExternalStore(seen.subscribe, seen.get, () => true);
  const fontsReady = useFontsReady();
  const hidden = acknowledged || !fontsReady;
  const ref = useRef<HTMLElement>(null);
  useReserveSpace(ref, !hidden);
  if (hidden) return null;
  return (
    <section ref={ref} className={styles.bar} aria-label={t('cookies.label')}>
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
