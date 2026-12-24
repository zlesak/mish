import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import actions from '../layout/actions.module.css';
import { infoHref } from '../paths';
import { COOKIES_KEY, createStore, readPref, writePref } from '../prefs/storage';
import styles from './CookieNotice.module.css';

const seen = createStore<boolean>(() => readPref(COOKIES_KEY) === '1');

const HEIGHT_VAR = '--mish-cookie-bar-height';

/**
 * While the bar is shown, the page reserves its height at the bottom (CSS in the module keyed on
 * `html[data-cookie-bar]`: padding-block-end and scroll-padding-block-end, so a focused element is scrolled clear of
 * the fixed bar, WCAG 2.4.11). The height is tracked with a ResizeObserver (the text wraps at 320 px) and taken from
 * its report, without measuring (#700): reading a size there lays the page out in the frame of the report, the bar's
 * width may change with it, and the page reports a "ResizeObserver loop" error.
 */
function useReserveSpace(ref: React.RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    const root = document.documentElement;
    const reserve = (height: number) => {
      if (root.style.getPropertyValue(HEIGHT_VAR) !== `${height}px`) root.style.setProperty(HEIGHT_VAR, `${height}px`);
    };
    // In the first frame already, before the observer's first report.
    reserve(el.offsetHeight);
    root.dataset['cookieBar'] = '';
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver((entries) => {
            const height = Math.round(entries.at(-1)?.borderBoxSize[0]?.blockSize ?? 0);
            if (height) reserve(height);
          });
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
  const hidden = useSyncExternalStore(seen.subscribe, seen.get, () => true);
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
        className={`${actions.button} ${actions.primary} ${styles.ok}`}
        onClick={() => {
          writePref(COOKIES_KEY, '1');
          seen.set(true);
          // #661: the button goes with the bar; the keyboard goes on in the content, which stays where it is.
          document.getElementById(MAIN_CONTENT_ID)?.focus({ preventScroll: true });
        }}
      >
        {t('cookies.ok')}
      </button>
    </section>
  );
}
