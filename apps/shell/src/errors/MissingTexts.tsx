import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { catalogFailures, type I18n } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import actions from '../layout/actions.module.css';
import { reportBoundaryError } from '../observability/rum';
import styles from './MissingTexts.module.css';

// Written here, not in a catalogue: shown when one did not arrive.
const texts = {
  cs: {
    said: 'Některé texty se nepodařilo načíst.',
    again: 'Ani teď se je nepodařilo načíst. Uložte si práci a obnovte stránku.',
    retry: 'Zkusit znovu',
  },
  en: {
    said: 'Some texts could not be loaded.',
    again: 'They still could not be loaded. Save your work and reload the page.',
    retry: 'Try again',
  },
};

/** Over every page while a catalogue is missing (#647). The page stays as it is, with what was typed. */
export function MissingTexts({ i18n }: { i18n: I18n }) {
  const failures = catalogFailures(i18n);
  // The language, so that the bar follows a change of it.
  const language = useSyncExternalStore(failures.subscribe, () => (failures.missing() ? i18n.language : ''));
  const missing = language !== '';
  const [state, setState] = useState<'new' | 'pending' | 'tried'>('new');
  // Where the person was before they came to the button, which a successful retry takes away.
  const beforeRef = useRef<HTMLElement | null>(null);
  const pressedRef = useRef(false);
  useEffect(() => {
    if (missing) {
      reportBoundaryError(Object.assign(new Error('catalogue not loaded'), { name: 'ChunkLoadError' }));
      return;
    }
    if (!pressedRef.current) return;
    pressedRef.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const back = beforeRef.current?.isConnected ? beforeRef.current : document.getElementById(PAGE_TITLE_ID);
    back?.focus();
  }, [missing]);
  if (!missing) return null;
  const text = texts[language === 'en' ? 'en' : 'cs'];
  return (
    <div className={styles.bar} role="alert">
      <span>{state === 'tried' ? text.again : text.said}</span>
      <button
        type="button"
        className={`${actions.button} ${actions.secondary}`}
        aria-disabled={state === 'pending'}
        onFocus={(event) => {
          beforeRef.current = event.relatedTarget as HTMLElement | null;
        }}
        // Safari gives a clicked button no focus and takes it away from a focused one.
        onMouseDown={(event) => {
          event.preventDefault();
          event.currentTarget.focus();
        }}
        onClick={() => {
          if (state === 'pending') return;
          pressedRef.current = true;
          setState('pending');
          void failures.retry().finally(() => setState(failures.missing() ? 'tried' : 'new'));
        }}
      >
        {text.retry}
      </button>
    </div>
  );
}
