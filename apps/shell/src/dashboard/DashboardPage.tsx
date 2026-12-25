import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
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
  // The texts of the tour's offer come beside the overview's, so the offer is there with the page (no shift).
  const { t } = useTranslation(['dashboard', ...(user && isOffered(user) ? ['tour'] : [])]);
  const teacher = hasRole('teacher');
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
