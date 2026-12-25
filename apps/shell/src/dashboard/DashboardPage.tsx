import { useAuth } from '@mish/auth';
import { hasFailed, useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
import { WithTexts } from '../texts';
import { isOffered, TourOfferSlot } from '../tour/TourOfferSlot';
import { StudentDashboard } from './StudentDashboard';
import { TeacherActions, TeacherDashboard } from './TeacherDashboard';
import styles from './Dashboard.module.css';

/**
 * Přehled po přihlášení (/dashboard, #63, R54): a lazy chunk of the shell, composed by the UI from existing listings
 * (R55). A teacher gets the teacher's blocks, everybody else (every signed-in user is a student, D1) the student's.
 * Every block has its own query, skeleton, empty state and error, so one failing request never breaks the page.
 */
export default function DashboardPage() {
  const { user, hasRole } = useAuth();
  const teacher = hasRole('teacher');
  // The texts of "Moje studium" (a student's) and of the tour's offer come beside the overview's: both are there with
  // the page, without one more round trip or a shift.
  const study = !teacher && !hasRole('admin');
  // One that failed before is left to the block, so that only the block waits for it.
  useTranslation([
    'dashboard',
    ...(study && !hasFailed('study') ? ['study'] : []),
    ...(user && isOffered(user) ? ['tour'] : []),
  ]);
  return (
    // #818: without its own texts the overview is a failed page, never keys.
    <WithTexts namespaces={['dashboard']}>
      <Overview />
    </WithTexts>
  );
}

function Overview() {
  const { user, hasRole } = useAuth();
  const teacher = hasRole('teacher');
  const { t } = useTranslation('dashboard');
  return (
    <ShellPage
      title={t('greeting', { name: user?.name ?? '' })}
      actions={teacher ? <TeacherActions /> : undefined}
      // #474: the offer opens the page. After the greeting, its actions and the lead it sat where the cookie bar,
      // fixed at the bottom of a 320 px screen, covered it until "Rozumím".
      notice={<TourOfferSlot />}
    >
      <p className={styles.lead}>{teacher ? t('lead.teacher') : t('lead.student')}</p>
      {teacher ? <TeacherDashboard /> : <StudentDashboard />}
    </ShellPage>
  );
}
