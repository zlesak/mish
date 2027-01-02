import { useId } from 'react';
import { useTranslation } from '@mish/i18n';
import { docsHref, paths } from '../paths';
import { groupsPath } from '../remotes';
import { ButtonLink, Item } from './Block';
import styles from './Dashboard.module.css';
import { links } from './links';

/**
 * The administrator's tasks (#1061, NAV-033): fixed ways into the app, nothing asked of the server, so the panel is
 * there at once and never fails. It stands above the teacher's or student's blocks.
 */
export function AdminTasks() {
  const { t } = useTranslation(['dashboard', 'shell']);
  const id = useId();
  const tasks = [
    { href: paths.people, name: t('dashboard:findPerson'), hint: t('dashboard:admin.findPersonHint') },
    { href: docsHref('teacher-leaving'), name: t('dashboard:admin.leaving'), hint: t('dashboard:admin.leavingHint') },
    { href: paths.useSummary, name: t('dashboard:useSummary'), hint: t('dashboard:admin.useSummaryHint') },
    { href: groupsPath, name: t('shell:nav.groups'), hint: t('dashboard:admin.groupsHint') },
  ];
  return (
    <div className={`${styles.grid} ${styles.admin}`}>
      <section className={`${styles.panel} ${styles.wide}`} aria-labelledby={id} data-tour="admin-tasks">
        <h2 id={id} className={styles.title}>
          {t('dashboard:admin.title')}
        </h2>
        <ul className={styles.list}>
          {tasks.map((task) => (
            <Item
              // Every task on a phone too, not only three rows.
              keep
              key={task.href}
              name={task.name}
              meta={task.hint}
              action={
                <ButtonLink
                  href={task.href}
                  label={t('dashboard:linkLabel', { action: t('dashboard:admin.open'), name: task.name })}
                >
                  {t('dashboard:admin.open')}
                </ButtonLink>
              }
            />
          ))}
        </ul>
        <div className={`${styles.row} ${styles.content}`}>
          <span>{t('dashboard:admin.content')}</span>
          <a href={links.models}>{t('shell:nav.models')}</a>
          <a href={links.chapters}>{t('shell:nav.chapters')}</a>
          <a href={links.quizzes}>{t('shell:nav.quizzes')}</a>
          <a href={links.courses}>{t('shell:nav.courses')}</a>
        </div>
      </section>
    </div>
  );
}
