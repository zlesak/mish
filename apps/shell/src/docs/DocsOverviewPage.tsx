import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { useDebouncedDraft } from '@mish/ui/filter-bar';
import { TextField } from '@mish/ui/text-field';
import { Button } from '@mish/ui/button';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { StatePage } from '@mish/remote-kit/state-page';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { docsHref } from '../paths';
import { ShellPage } from '../layout/ShellPage';
import { LoadingStatus } from '../layout/PageLoading';
import { docsAreas, normalizeRole, type DocsArea, type DocsEntry } from './guide';
import { MAX_QUERY_LENGTH, queryWords, searchGuides } from './search';
import { useGuideTexts } from './useGuideTexts';
import { useVisibleEntries } from './useVisibleEntries';
import styles from './Docs.module.css';

const NONE: DocsEntry[] = [];
/** How long the typing rests before the number of hits is said. */
const ANNOUNCE_AFTER_MS = 500;

/** `value`, while `delayed` only after neither it nor what is `typed` has changed for a while. */
function useSettled(value: string, typed: string, delayed: boolean): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayed ? ANNOUNCE_AFTER_MS : 0);
    return () => clearTimeout(timer);
  }, [value, typed, delayed]);
  return delayed ? settled : value;
}

/**
 * The search and the area in the address (`?q=…&area=…`), each change in place of the history entry, so a reload, a
 * shared link and Back from an opened guide find them again.
 */
function useSearchAddress() {
  const [params, setParams] = useSearchParams();
  const write = (name: string, value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  // The field keeps its own text and caret: the address follows it in a transition.
  const [query, type] = useDebouncedDraft(
    (params.get('q') ?? '').slice(0, MAX_QUERY_LENGTH),
    (value) => write('q', value),
    0,
  );
  return {
    query,
    setQuery: (value: string) => type(value.slice(0, MAX_QUERY_LENGTH)),
    area: docsAreas.find((a) => a === params.get('area')) ?? null,
    setArea: (area: DocsArea | null) => write('area', area ?? ''),
  };
}

/**
 * `/help`: the guides the user may read as rows under their areas (#666), with search and an area filter (#60): buttons,
 * on a narrow window a select. While something is searched (#1060) the rows are the hits, best first, in titles,
 * headings and texts; the texts are loaded only then. A list that did not load has a retry. While only the role list is asked again, the public guides stay with the notice and its busy button.
 */
export function DocsOverviewPage() {
  const { t } = useTranslation('docs');
  const entries = useVisibleEntries();
  const { query, setQuery, area, setArea } = useSearchAddress();
  const headingId = useId();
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
    entries.status === 'ready' ? entries.data : busy ? { visible: entries.publicEntries, roleFailed: true } : undefined;
  const words = queryWords(query);
  const searching = words.length > 0;
  const { texts, pending, failed } = useGuideTexts(list?.visible ?? NONE, searching);
  const hits = searching ? searchGuides(list?.visible ?? NONE, texts, words) : [];
  const shown = (searching ? hits.map((hit) => hit.entry) : (list?.visible ?? NONE)).filter(
    (entry) => !area || entry.area === area,
  );
  const partial = !!hits[0] && hits[0].found < words.length;
  const number = { count: shown.length };
  const total = partial && shown.length ? t('partial', number) : t('count', number);
  const counted = useSettled(pending ? t('searchingTexts') : total, query, searching);
  // A changed text makes the notice speak again; without one a second failure would pass in silence.
  const retryState = busy ? t('loading') : roleRetried && roleFailed ? t('roleRetryFailed') : null;

  const body = (() => {
    // The list is longer than the viewport: its room is reserved so the footer does not jump when it arrives (CLS).
    if (!list && entries.status === 'loading')
      return (
        <div className={styles.pending}>
          <LoadingStatus text={t('loading')} />
        </div>
      );
    if (!list) return null;
    const { visible, roleFailed } = list;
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
          <label className={styles.areaSelect}>
            {t('area.label')}
            <select
              value={area ?? ''}
              onChange={(event) => setArea(docsAreas.find((a) => a === event.target.value) ?? null)}
            >
              <option value="">{t('area.all')}</option>
              {areas.map((a) => (
                <option key={a} value={a}>
                  {areaLabel(t, a)}
                </option>
              ))}
            </select>
          </label>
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
        {/* One box for both, so the empty region takes no room of its own in the column. */}
        <div>
          <p role="status" className={styles.count}>
            {counted}
          </p>
          {/* There before the note is, and unchanged from letter to letter: the note is said once. */}
          <div role="status">
            {failed > 0 ? <p className={styles.count}>{t('textsFailed', { count: failed })}</p> : null}
          </div>
        </div>
        {shown.length === 0 && pending ? null : shown.length === 0 ? (
          <EmptyState
            kind={visible.length === 0 ? 'no-content' : 'no-match'}
            title={visible.length === 0 ? t('empty.title') : t('noMatch.title')}
            description={visible.length === 0 ? t('empty.text') : t('noMatch.text')}
          />
        ) : searching ? (
          <section className={styles.group} aria-labelledby={`${headingId}-hits`}>
            <h2 id={`${headingId}-hits`}>{t('results')}</h2>
            <EntityList>
              {hits
                .filter((hit) => shown.includes(hit.entry))
                .map(({ entry, sectionId, heading, snippet }) => (
                  <EntityRow
                    key={entry.id}
                    titleLevel={3}
                    title={
                      <Link to={sectionId ? `${docsHref(entry.id)}#content-${sectionId}` : docsHref(entry.id)}>
                        {entry.title}
                      </Link>
                    }
                    description={
                      snippet ? (
                        <>
                          {heading ? <b className={styles.section}>{heading}</b> : null}
                          {snippet}
                        </>
                      ) : (
                        entry.summary
                      )
                    }
                    meta={[{ value: areaLabel(t, entry.area) }, { value: audience(entry.roles, t) }]}
                  />
                ))}
            </EntityList>
          </section>
        ) : (
          areas
            .filter((a) => shown.some((entry) => entry.area === a))
            .map((a) => (
              <section key={a} className={styles.group} aria-labelledby={`${headingId}-${a}`}>
                <h2 id={`${headingId}-${a}`}>{areaLabel(t, a)}</h2>
                <EntityList>
                  {shown
                    .filter((entry) => entry.area === a)
                    .map((entry) => (
                      <EntityRow
                        key={entry.id}
                        titleLevel={3}
                        title={<Link to={docsHref(entry.id)}>{entry.title}</Link>}
                        description={entry.summary}
                        meta={[{ value: audience(entry.roles, t) }]}
                      />
                    ))}
                </EntityList>
              </section>
            ))
        )}
      </>
    );
  })();

  if (!list && entries.status !== 'loading')
    return (
      <StatePage
        Page={ShellPage}
        kind={navigator.onLine ? 'failed' : 'offline'}
        title={t('title')}
        text={t('failed')}
        alert
        actions={
          <Button id={retryFocus.retryId} onPress={(event) => retry(event.target)}>
            {t('error.retry', { ns: 'shell' })}
          </Button>
        }
      />
    );

  return (
    <ShellPage title={t('title')}>
      <div className={styles.overview}>
        <p className={styles.intro}>{t('intro')}</p>
        {body}
      </div>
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
