import { useCallback, useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import styles from './Toggletip.module.css';

export interface ToggletipAwaitedProps {
  /** The panel's id: marks what is shown here as a part of its "?" (`data-toggletip-message`). */
  owner: string;
  /** The code did not arrive: the message with a retry; else the waiting state. */
  failed: boolean;
  /** Retries of this failure that did not help. */
  retries: number;
  /** Where the panel would be rendered, so that this shows in fullscreen too. Default `document.body`. */
  container?: Element | null | undefined;
  onRetry: () => void;
  onClose: () => void;
  /** Returns the keyboard to "?". */
  back: () => void;
}

/** Safari gives a clicked button no focus and takes it from a focused one: it would count as leaving "?". */
const keepFocus = (event: MouseEvent<HTMLButtonElement>) => {
  event.preventDefault();
  event.currentTarget.focus();
};

/**
 * Stands for the panel while its code is on the way (said only once that takes long) or did not arrive (#527). Not the
 * page's `LazySection`: a part shared with it would change how the pages without a "?" are split.
 */
export function ToggletipAwaited({ owner, failed, retries, container, onRetry, onClose, back }: ToggletipAwaitedProps) {
  const { t } = useTranslation('common');
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 500);
    return () => clearTimeout(timer);
  }, []);
  const holdFocus = useCallback((retry: HTMLButtonElement | null) => retry?.focus(), []);

  // Past an end of the message the keyboard goes on from "?", not from the end of the page.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = event.currentTarget.querySelectorAll('button');
    if (event.key !== 'Tab' || event.target !== buttons[event.shiftKey ? 0 : buttons.length - 1]) return;
    back();
    if (event.shiftKey) event.preventDefault();
  };

  return createPortal(
    <div
      data-toggletip-message={owner}
      // Not made inert by an open dialog.
      data-react-aria-top-layer="true"
      className={failed ? styles.message : late ? `${styles.message} ${styles.waiting}` : styles.unseen}
      role={failed ? undefined : 'status'}
      onKeyDown={failed ? onKeyDown : undefined}
    >
      {failed ? (
        <Notification
          tone="warning"
          title={t('lazyFailed.title')}
          action={
            <div className={styles.actions}>
              <button type="button" ref={holdFocus} onMouseDown={keepFocus} onClick={onRetry}>
                {t('lazyFailed.retry')}
              </button>
              <button type="button" onMouseDown={keepFocus} onClick={onClose}>
                {t('lazyFailed.close')}
              </button>
            </div>
          }
        >
          {/* A new node each time: announced again. */}
          {retries > 0 ? <span key={retries}>{t('lazyFailed.text')}</span> : null}
        </Notification>
      ) : late ? (
        t('lazyLoading')
      ) : null}
    </div>,
    container ?? document.body,
  );
}
