import { useEffect, useRef } from 'react';
import { MAIN_CONTENT_ID, PAGE_TITLE_ID } from '@mish/ui/page';
import { ErrorBody } from './errors/ErrorView';
import { reloadForRetry } from './errors/retry';
import { correlationIdOf } from './errors/ServerErrorPage';
import actions from './layout/actions.module.css';
import { storedLanguage } from './prefs/language';

// Written here, not taken from a catalogue: the crash page needs none (#667). ErrorBoundary.test.tsx keeps them equal
// to the catalogue's.
const texts = {
  cs: {
    title: 'Něco se pokazilo u nás',
    text: 'Nejde o chybu na vaší straně. Zkuste to za chvíli znovu.',
    code: 'Kód chyby pro správce:',
    retry: 'Zkusit znovu',
    home: 'Na úvod',
  },
  en: {
    title: 'Something went wrong on our side',
    text: 'It is not your fault. Please try again in a moment.',
    code: 'Error code for the administrator:',
    retry: 'Try again',
    home: 'To the home page',
  },
};

/**
 * Last-resort 500 page when the shell itself fails to render (the top-level boundary in Root), in the errors' template
 * without the header. It depends on nothing that could have failed (no router, no lazily loaded component, no
 * catalogue) and reads well without the style sheets: one h1, one sentence, the correlation id of a failed request when
 * the error carries one, and plain actions.
 */
export function AppError({ error }: { error?: unknown }) {
  const text = texts[storedLanguage() === 'en' ? 'en' : 'cs'];
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `MISH – ${text.title}`;
    headingRef.current?.focus();
  }, [text]);
  return (
    <main id={MAIN_CONTENT_ID}>
      <h1 ref={headingRef} id={PAGE_TITLE_ID} tabIndex={-1}>
        {text.title}
      </h1>
      <div role="alert">
        <ErrorBody code="500" text={text.text} codeLabel={text.code} correlationId={correlationIdOf(error)}>
          <button type="button" className={`${actions.button} ${actions.primary}`} onClick={reloadForRetry}>
            {text.retry}
          </button>
          <a className={`${actions.button} ${actions.secondary}`} href="/">
            {text.home}
          </a>
        </ErrorBody>
      </div>
    </main>
  );
}
