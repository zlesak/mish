import { useAuth } from '@mish/auth';
import { problemMessage, useTranslation } from '@mish/i18n';
import { ErrorView } from '../errors/ErrorView';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';

/**
 * 403 page: the user is signed in but lacks the route's role. Text = the catalog text of the API's ROLE_REQUIRED, so
 * the page and a refused request say the same, then who is signed in and how to get the teacher role (#64). (Content
 * a student may not see is a 404 instead, D7.)
 */
export function ForbiddenPage() {
  const { t, i18n } = useTranslation('shell');
  const { user } = useAuth();
  const roles = (user?.roles ?? []).map((role) => t('profile.role', { role })).join(', ');
  return (
    <ErrorView
      title={t('forbidden.title')}
      code="403"
      text={
        <>
          {problemMessage(i18n, { code: 'ROLE_REQUIRED' })}
          {user ? <> {t('forbidden.text', { name: user.name, roles })}</> : null}
        </>
      }
      hint={t('forbidden.hint')}
    >
      <a className={`${actions.button} ${actions.primary}`} href={paths.landing}>
        {t('forbidden.home')}
      </a>
    </ErrorView>
  );
}
