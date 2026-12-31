import { useAuth } from '@mish/auth';
import { problemMessage, useTranslation } from '@mish/i18n';
import { ErrorView } from '../errors/ErrorView';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';

/**
 * The page of a role the signed-in user lacks: who is signed in and how to get the teacher role (#64). No request was
 * refused, so there is no code of a fault. (Content a student may not see is a 404 instead, D7.)
 */
export function ForbiddenPage() {
  const { t, i18n } = useTranslation('shell');
  const { user } = useAuth();
  const roles = (user?.roles ?? []).map((role) => t('profile.role', { role })).join(', ');
  return (
    <ErrorView
      kind="forbidden"
      title={t('forbidden.title')}
      text={user ? t('forbidden.text', { name: user.name, roles }) : problemMessage(i18n, { code: 'ROLE_REQUIRED' })}
      hint={t('forbidden.hint')}
    >
      <a className={`${actions.button} ${actions.primary}`} href={paths.landing}>
        {t('forbidden.home')}
      </a>
    </ErrorView>
  );
}
