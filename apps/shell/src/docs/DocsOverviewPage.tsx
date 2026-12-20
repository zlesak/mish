import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { EmptyState } from '@mish/ui/empty-state';
import { TextField } from '@mish/ui/text-field';
import { docsHref } from '../paths';
import { ShellPage } from '../layout/ShellPage';
import { docsAreas, matchesQuery, normalizeRole, type DocsArea } from './guide';
import { useVisibleEntries } from './useVisibleEntries';
import styles from './Docs.module.css';

/** `/help`: the guides the user may read as cards, with search and an area filter (#60). */
export function DocsOverviewPage() {
  const { t } = useTranslation('docs');
  const entries = useVisibleEntries();
  const [query, setQuery] = useState('');
  const [area, setArea] = useState<DocsArea | null>(null);
  const statusId = useId();

  const body = (() => {
    if (entries.status === 'loading') return <p role="status">{t('loading')}</p>;
    if (entries.status !== 'ready') return <p role="alert">{t('failed')}</p>;
    const { visible, roleFailed } = entries.data;
    const shown = visible.filter((entry) => (!area || entry.area === area) && matchesQuery(entry, query));
    const areas = docsAreas.filter((a) => visible.some((entry) => entry.area === a));
    return (
      <>
        {roleFailed ? <p role="alert">{t('roleFailed')}</p> : null}
        <div className={styles.tools}>
          <TextField
            type="search"
            label={t('search.label')}
            placeholder={t('search.placeholder')}
            value={query}
            onChange={setQuery}
          />
          <div role="group" aria-label={t('area.label')} className={styles.areas}>
            {[null, ...areas].map((a) => (
              <button
                key={a ?? 'all'}
                type="button"
                className={styles.area}
                aria-pressed={area === a}
                onClick={() => setArea(a)}
              >
                {a ? areaLabel(t, a) : t('area.all')}
              </button>
            ))}
          </div>
        </div>
        <p role="status" id={statusId} className={styles.count}>
          {t('count', { count: shown.length })}
        </p>
        {shown.length === 0 ? (
          <EmptyState
            kind={visible.length === 0 ? 'no-content' : 'no-match'}
            title={visible.length === 0 ? t('empty.title') : t('noMatch.title')}
            description={visible.length === 0 ? t('empty.text') : t('noMatch.text')}
          />
        ) : (
          <ul className={styles.cards} aria-describedby={statusId}>
            {shown.map((entry) => (
              <li key={entry.id} className={styles.card}>
                <p className={styles.meta}>
                  <span>{areaLabel(t, entry.area)}</span>
                  <span className={styles.role}>{audience(entry.roles, t)}</span>
                </p>
                <h2 className={styles.cardTitle}>
                  <Link to={docsHref(entry.id)}>{entry.title}</Link>
                </h2>
                <p>{entry.summary}</p>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  })();

  return (
    <ShellPage title={t('title')}>
      <p className={styles.intro}>{t('intro')}</p>
      {body}
    </ShellPage>
  );
}

type T = (key: string) => string;

export function areaLabel(t: T, area: DocsArea): string {
  if (area === 'chapter') return t('area.chapter');
  if (area === 'course') return t('area.course');
  if (area === 'model') return t('area.model');
  return area === 'quiz' ? t('area.quiz') : t('area.account');
}

/** "Pro všechny" or the roles a guide is for. */
export function audience(roles: readonly string[], t: T): string {
  const own = roles.map(normalizeRole);
  if (own.length === 0 || own.includes('student')) return t('audience.all');
  return own.includes('teacher') ? t('audience.teacher') : t('audience.admin');
}
