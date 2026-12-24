import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { EmptyState } from '@mish/ui/empty-state';
import { TextField } from '@mish/ui/text-field';
import { Button } from '@mish/ui/button';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { docsHref } from '../paths';
import { ShellPage } from '../layout/ShellPage';
import { LoadingStatus } from '../layout/PageLoading';
import { docsAreas, matchesQuery, normalizeRole, type DocsArea } from './guide';
import { useVisibleEntries } from './useVisibleEntries';
import styles from './Docs.module.css';

/**
 * `/help`: the guides the user may read as cards, with search and an area filter (#60). A list that did not load has a
 * retry. While only the role list is asked again, the public guides stay with the notice and its busy button.
 */
export function DocsOverviewPage() {
  const { t } = useTranslation('docs');
  const entries = useVisibleEntries();
  const [query, setQuery] = useState('');
  const [area, setArea] = useState<DocsArea | null>(null);
  const statusId = useId();
  // A retry pressed in the role notice: the list it was pressed in stays on the screen until the answer.
  const [roleRetried, setRoleRetried] = useState(false);
  const roleFailed = entries.status === 'ready' && entries.data.roleFailed;
  const busy = roleRetried && entries.status === 'loading';
  // After a pressed retry the keyboard goes to the page, or back to the button when it failed again (#441).
  const retryFocus = useRetryFocus(
    entries.status === 'ready',
    entries.status === 'ready' ? roleFailed : entries.status !== 'loading',
    () => document.getElementById(MAIN_CONTENT_ID),
  );
  const retry = (pressed: EventTarget) => {
    const asked = entries.retry();
    retryFocus.arm(pressed, asked);
    if (!roleFailed) return;
    setRoleRetried(true);
    void asked.then(({ isError }) => setRoleRetried(isError));
  };
  const retryButton = (
    <Button
      variant="secondary"
      id={retryFocus.retryId}
      isPending={busy}
      pendingLabel={t('loading')}
      onPress={(event) => retry(event.target)}
    >
      {t('error.retry', { ns: 'shell' })}
    </Button>
  );
  const list =
    entries.status === 'ready'
      ? entries.data
      : busy
        ? { visible: entries.publicEntries, roleFailed: true }
        : undefined;
  // A changed text makes the notice speak again; without one a second failure would pass in silence.
  const retryState = busy ? t('loading') : roleRetried && roleFailed ? t('roleRetryFailed') : null;

  const body = (() => {
    if (!list && entries.status === 'loading') return <LoadingStatus text={t('loading')} />;
    if (!list) return <Notification tone="danger" title={t('failed')} action={retryButton} />;
    const { visible, roleFailed } = list;
    const shown = visible.filter((entry) => (!area || entry.area === area) && matchesQuery(entry, query));
    const areas = docsAreas.filter((a) => visible.some((entry) => entry.area === a));
    return (
      <>
        {roleFailed ? (
          <Notification tone="warning" title={t('roleFailed')} action={retryButton}>
            {retryState}
          </Notification>
        ) : null}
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
