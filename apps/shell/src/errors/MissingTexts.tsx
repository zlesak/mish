import { useEffect, useState, useSyncExternalStore } from 'react';
import { catalogFailures, type I18n } from '@mish/i18n';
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
  const missing = useSyncExternalStore(failures.subscribe, failures.missing);
  const [state, setState] = useState<'new' | 'pending' | 'tried'>('new');
  useEffect(() => {
    if (missing) reportBoundaryError(Object.assign(new Error('catalogue not loaded'), { name: 'ChunkLoadError' }));
  }, [missing]);
  if (!missing) return null;
  const text = texts[i18n.language === 'en' ? 'en' : 'cs'];
  return (
    <div className={styles.bar} role="alert">
      <span>{state === 'tried' ? text.again : text.said}</span>
      <button
        type="button"
        className={`${actions.button} ${actions.secondary}`}
        aria-disabled={state === 'pending'}
        onClick={() => {
          if (state === 'pending') return;
          setState('pending');
          void failures.retry().finally(() => setState('tried'));
        }}
      >
        {text.retry}
      </button>
    </div>
  );
}
