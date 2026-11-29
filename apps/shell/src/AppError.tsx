import { useEffect } from 'react';
import { useTranslation } from '@mish/i18n';
import { formatDocumentTitle, MAIN_CONTENT_ID } from '@mish/ui/page';
import { ErrorBody } from './errors/ErrorView';
import { correlationIdOf } from './errors/ServerErrorPage';
import actions from './layout/actions.module.css';

/**
 * Last-resort 500 page when the shell itself fails to render (the top-level boundary in Root). It depends on nothing
 * that could have failed (no router, no lazily loaded component): one h1, the catalog text, the correlation id of a
 * failed request when the error carries one, and plain actions.
 */
export function AppError({ error }: { error?: unknown }) {
  const { t } = useTranslation('shell');
  const title = t('error.title');
  useEffect(() => {
    document.title = formatDocumentTitle(title, t('app.name'));
  }, [title, t]);
  return (
    <main id={MAIN_CONTENT_ID}>
      <h1>{title}</h1>
      <div role="alert">
        <ErrorBody code="500" text={t('error.text')} correlationId={correlationIdOf(error)}>
          <button
            type="button"
            className={`${actions.button} ${actions.primary}`}
            onClick={() => window.location.reload()}
          >
            {t('error.retry')}
          </button>
          <a className={`${actions.button} ${actions.secondary}`} href="/">
            {t('error.home')}
          </a>
        </ErrorBody>
      </div>
    </main>
  );
}
