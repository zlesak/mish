// The notice five minutes before the end (ASM-098) and the warning a minute before it (ASM-011), which takes its place,
// seen and heard in the viewer's full screen too (#876), where the page
// with its notice is out of reach. Each is announced once, where it came up: by the page's notice, or by a region that is
// in full screen before its text. Entering or leaving full screen says nothing.
import { createContext, useCallback, use, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import styles from './Player.module.css';

export interface TimeWarning {
  /** The warning is on the page. */
  up: boolean;
  /** It is still the five minute one. */
  early: boolean;
  /** It came up in the full screen that is still on. */
  speak: boolean;
  onFullscreen: (active: boolean) => void;
}

/** `null` = an attempt without a time limit. */
export const TimeWarningContext = createContext<TimeWarning | null>(null);

/** Where the warning came up; `said` = in a full screen that was left since. */
type Came = null | 'page' | 'full' | 'said';

export function useTimeWarning() {
  const [came, setCame] = useState<Came>(null);
  const [early, setEarly] = useState(false);
  const fullRef = useRef(false);
  const raise = useCallback((first: boolean) => {
    setEarly(first);
    setCame(fullRef.current ? 'full' : 'page');
  }, []);
  const onFullscreen = useCallback((active: boolean) => {
    fullRef.current = active;
    if (!active) setCame((c) => (c === 'full' ? 'said' : c));
  }, []);
  return { came, early, raise, onFullscreen };
}

/** The warning in full screen, above the question. */
export function FullscreenTimeWarning() {
  const warning = use(TimeWarningContext);
  const { t } = useTranslation('quiz-player');
  if (!warning) return null;
  const { up, speak, early } = warning;
  const title = early ? t('player.timer.earlyTitle') : t('player.timer.warningTitle');
  return (
    <>
      <p aria-live="assertive" aria-atomic="true" className={styles.visuallyHidden}>
        {up && speak ? `${title}. ${t('player.timer.warningText')}` : ''}
      </p>
      {up ? (
        // Read once: by the region above while it speaks.
        <div className={styles.fullWarning} aria-hidden={speak || undefined}>
          <Notification tone="warning" live="off" title={title}>
            {t('player.timer.warningText')}
          </Notification>
        </div>
      ) : null}
    </>
  );
}
