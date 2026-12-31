import { useEffect, useRef } from 'react';
import { ErrorLayout, FaultStrip, faultOf, MAIN_CONTENT_ID, PAGE_TITLE_ID } from '@mish/ui/page';
import { reloadForRetry } from './errors/retry';
import actions from './layout/actions.module.css';
import { storedLanguage } from './prefs/language';

// Written here, not taken from a catalogue: the crash page needs none (#667). ErrorBoundary.test.tsx keeps them equal
// to the catalogue's.
const texts = {
  cs: {
    title: 'Něco se pokazilo u nás',
    text: 'Nejde o chybu na vaší straně. Zkuste to za chvíli znovu.',
    retry: 'Zkusit znovu',
    home: 'Na úvod',
    fault: {
      code: 'Kód pro správce',
      hint: 'Když se to opakuje, pošlete správci tento kód.',
      copy: 'Kopírovat údaje',
      copied: 'Údaje jsou zkopírované.',
      copyFailed: 'Zkopírovat se nepodařilo. Opište prosím kód.',
      report: 'MISH – hlášení chyby',
      request: 'Požadavek',
      answer: 'Odpověď serveru',
      time: 'Čas',
      address: 'Stránka',
    },
  },
  en: {
    title: 'Something went wrong on our side',
    text: 'It is not your fault. Please try again in a moment.',
    retry: 'Try again',
    home: 'To the home page',
    fault: {
      code: 'Code for the administrator',
      hint: 'If it happens again, send the administrator this code.',
      copy: 'Copy the details',
      copied: 'The details are copied.',
      copyFailed: 'Copying did not work. Please write the code down.',
      report: 'MISH – fault report',
      request: 'Request',
      answer: 'Server answer',
      time: 'Time',
      address: 'Page',
    },
  },
};

/**
 * Last-resort 500 page when the shell itself fails to render (the top-level boundary in Root), in the states' template
 * without the header. It depends on nothing that could have failed (no router, no lazily loaded component, no
 * catalogue) and reads well without the style sheets: one h1, one sentence, the code of a failed request when the
 * error names one, and plain actions.
 */
export function AppError({ error }: { error?: unknown }) {
  const text = texts[storedLanguage() === 'en' ? 'en' : 'cs'];
  const headingRef = useRef<HTMLHeadingElement>(null);
  const fault = faultOf(error);
  useEffect(() => {
    document.title = `MISH – ${text.title}`;
    headingRef.current?.focus();
  }, [text]);
  return (
    <main id={MAIN_CONTENT_ID} className={actions.alone}>
      <div role="alert">
        <ErrorLayout
          kind="server"
          heading={
            <h1 ref={headingRef} id={PAGE_TITLE_ID} tabIndex={-1}>
              {text.title}
            </h1>
          }
          text={text.text}
          reference={fault ? <FaultStrip fault={fault} labels={text.fault} /> : null}
          actions={
            <>
              <button type="button" className={`${actions.button} ${actions.primary}`} onClick={reloadForRetry}>
                {text.retry}
              </button>
              <a className={`${actions.button} ${actions.secondary}`} href="/">
                {text.home}
              </a>
            </>
          }
        />
      </div>
    </main>
  );
}
