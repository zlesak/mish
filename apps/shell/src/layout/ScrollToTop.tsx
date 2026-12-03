import { ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import styles from './ScrollToTop.module.css';

/** The button appears after scrolling about this many window heights. */
const SHOW_AFTER_SCREENS = 2;

/** Scrolls smoothly (at once with reduced motion) and moves the focus to the main content. */
export function scrollToTop() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  document.getElementById('main-content')?.focus({ preventScroll: true });
}

/**
 * "Nahoru": a round button in the free right gutter beside the content column (never over content: the stylesheet
 * hides it when the gutter is too narrow, and the footer link takes over), there once the page has been scrolled about
 * two window heights. It moves the focus to the main content so a keyboard user does not lose their place when the
 * button goes away.
 */
export function ScrollToTop() {
  const { t } = useTranslation('shell');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > window.innerHeight * SHOW_AFTER_SCREENS);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  if (!visible) return null;
  return (
    <button
      type="button"
      className={styles.button}
      aria-label={t('scrollTop')}
      title={t('scrollTop')}
      onClick={scrollToTop}
    >
      <ArrowUp className={styles.glyph} strokeWidth={2} aria-hidden="true" focusable="false" />
    </button>
  );
}
