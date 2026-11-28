import { useEffect } from 'react';
import { useTranslation } from '@mish/i18n';
import { formatDocumentTitle, MAIN_CONTENT_ID } from '@mish/ui/page';

/**
 * Last-resort page when the shell itself fails to render (the top-level boundary in Root). It depends on nothing that
 * could have failed (no router, no lazily loaded component): one h1, a catalog message and a plain link home.
 */
export function AppError() {
  const { t } = useTranslation('shell');
  const title = t('error.title');
  useEffect(() => {
    document.title = formatDocumentTitle(title, t('app.name'));
  }, [title, t]);
  return (
    <main id={MAIN_CONTENT_ID}>
      <h1>{title}</h1>
      <p role="alert">{t('error.text')}</p>
      <p>
        <a href="/">{t('notFound.home')}</a>
      </p>
    </main>
  );
}
