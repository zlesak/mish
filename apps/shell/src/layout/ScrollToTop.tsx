import { ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import styles from './ScrollToTop.module.css';

/** How far down the page has to be scrolled before the button appears (about one screen). */
const SHOW_AFTER_PX = 600;

/**
 * "Nahoru": a round button in the bottom right corner, there only once the page has been scrolled a good way down
 * (long listings, the documentation). It scrolls smoothly (at once with reduced motion), then moves the focus to the
 * main content so a keyboard user does not lose their place when the button goes away.
 */
export function ScrollToTop() {
  const { t } = useTranslation('shell');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > SHOW_AFTER_PX);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  if (!visible) return null;
  return (
    <button
      type="button"
      className={styles.button}
      aria-label={t('scrollTop')}
      title={t('scrollTop')}
      onClick={() => {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
        document.getElementById('main-content')?.focus({ preventScroll: true });
      }}
    >
      <ArrowUp className={styles.glyph} strokeWidth={2} aria-hidden="true" focusable="false" />
    </button>
  );
}
