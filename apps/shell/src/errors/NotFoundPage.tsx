import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';
import { remotes } from '../remotes';
import { ErrorView } from './ErrorView';

/**
 * 404 (#64): an unknown path, and every path under a remote it does not know (contract `NotFound`). Also what a
 * student gets for a draft or content not made available to them (D7: the page does not reveal it exists).
 */
export function NotFoundPage() {
  const { t } = useTranslation('shell');
  return (
    <ErrorView title={t('notFound.title')} code="404" text={t('notFound.text')}>
      <a className={`${actions.button} ${actions.primary}`} href={paths.landing}>
        {t('notFound.home')}
      </a>
      <a className={`${actions.button} ${actions.secondary}`} href={remotes.chapters.basePath}>
        {t('notFound.chapters')}
      </a>
    </ErrorView>
  );
}
