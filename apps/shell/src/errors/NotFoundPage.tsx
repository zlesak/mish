import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';
import { remotes } from '../remotes';
import { ErrorView } from './ErrorView';

/**
 * An unknown path (#64), and every path under a remote it does not know (contract `NotFound`). No code of a fault: a
 * mistyped address is none. Content that cannot be opened has its own page (`UnavailablePage` of @mish/remote-kit).
 */
export function NotFoundPage() {
  const { t } = useTranslation('shell');
  return (
    <ErrorView kind="not-found" title={t('notFound.title')} text={t('notFound.text')}>
      <a className={`${actions.button} ${actions.primary}`} href={paths.landing}>
        {t('notFound.home')}
      </a>
      <a className={`${actions.button} ${actions.secondary}`} href={remotes.chapters.basePath}>
        {t('notFound.chapters')}
      </a>
    </ErrorView>
  );
}
