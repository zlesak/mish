import { useAuth, type Role } from '@mish/auth';
import { problemMessage, useTranslation } from '@mish/i18n';
import { ErrorView } from '../errors/ErrorView';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';

/**
 * The page of a role the signed-in user lacks: who is signed in and, for the teacher's role, how to get it (#64). No request was
 * refused, so there is no code of a fault. (Content a student may not see is a 404 instead, D7.)
 */
export function ForbiddenPage({ role }: { role: Role }) {
  const { t, i18n } = useTranslation('shell');
  const { user } = useAuth();
  const roles = (user?.roles ?? []).map((role) => t('profile.role', { role })).join(', ');
  return (
    <ErrorView
      kind="forbidden"
      title={t('forbidden.title')}
      text={user ? t('forbidden.text', { name: user.name, roles }) : problemMessage(i18n, { code: 'ROLE_REQUIRED' })}
      hint={role === 'teacher' ? t('forbidden.hint') : undefined}
    >
      <a className={`${actions.button} ${actions.primary}`} href={paths.landing}>
        {t('forbidden.home')}
      </a>
    </ErrorView>
  );
}
