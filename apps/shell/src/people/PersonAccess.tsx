import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useGetPersonAccess, type AccessItem, type AccessList, type AccessSource } from '@mish/api-client/users';
import { normalizeSearchText, searchWords } from '@mish/content';
import { useFormat, useTranslation } from '@mish/i18n';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { links } from '../dashboard/links';
import actions from '../layout/actions.module.css';
import styles from './People.module.css';

const STEP = 20;

/**
 * What the person can open and why (#1061, AUTH-029): published chapters and quizzes with the source of the access, never
 * results. The whole view is one answer (one audit record, AUD-014), so the search and "show more" ask nothing.
 */
export function PersonAccess({ personId }: { personId: string }) {
  const { t } = useTranslation('people');
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState('');
  const access = useGetPersonAccess(personId, {
    query: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
  });
  const retry = useRetryFocus(access.data !== undefined, access.isError, headingRef);
  const data = access.data;
  // As the people search: every word in the name, in any order, without case and diacritics.
  const words = searchWords(query);
  const searching = words.length > 0;
  const matching = (list: AccessList) =>
    list.elements.filter((item) => {
      const name = normalizeSearchText(item.name);
      return words.every((word) => name.includes(word));
    });
  const cut = (list: AccessList) => list.openTotal + list.otherTotal > list.elements.length;
  const found = data ? matching(data.chapters).length + matching(data.quizzes).length : 0;
  const someCut = data !== undefined && (cut(data.chapters) || cut(data.quizzes));
  return (
    <>
      <section className={styles.section} aria-labelledby={headingId}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          {t('access.title')}
        </h2>
        {data?.byRole ? (
          <p className={styles.text}>{t('access.byRole')}</p>
        ) : (
          <>
            <p className={styles.text}>{t('access.only')}</p>
            {access.isError && !data ? (
              <Notification
                tone="danger"
                title={t('access.failed')}
                action={
                  <button
                    type="button"
                    id={retry.retryId}
                    className={`${actions.button} ${actions.secondary}`}
                    onClick={(event) => retry.arm(event.currentTarget, access.refetch())}
                  >
                    {t('error.retry')}
                  </button>
                }
              >
                {t('error.text')}
              </Notification>
            ) : !data ? (
              <Skeleton label={t('access.loading')} rows={3} />
            ) : (
              <>
                <TextField type="search" label={t('access.search')} value={query} onChange={setQuery} />
                {data.publicSample === null ? null : (
                  <p className={styles.text}>{t('access.publicSample', { name: data.publicSample })}</p>
                )}
                <div role="status">
                  {!searching ? null : found > 0 ? (
                    <p className={styles.text}>{t('access.found', { count: found })}</p>
                  ) : someCut ? null : (
                    <p className={styles.text}>{t('access.notFound')}</p>
                  )}
                  {searching && someCut ? <p className={styles.text}>{t('access.searchCut')}</p> : null}
                </div>
              </>
            )}
          </>
        )}
      </section>
      {data && !data.byRole ? (
        <>
          <Items kind="chapters" list={data.chapters} items={matching(data.chapters)} searching={searching} />
          <Items kind="quizzes" list={data.quizzes} items={matching(data.quizzes)} searching={searching} />
        </>
      ) : null}
    </>
  );
}

function Items({
  kind,
  list,
  items,
  searching,
}: {
  kind: 'chapters' | 'quizzes';
  list: AccessList;
  items: readonly AccessItem[];
  searching: boolean;
}) {
  const { t } = useTranslation('people');
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [size, setSize] = useState(STEP);
  /** The first row "show more" brought, for the keyboard. */
  const focusRef = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (focusRef.current === undefined) return;
    sectionRef.current?.querySelectorAll<HTMLElement>('h3 a')[focusRef.current]?.focus();
    focusRef.current = undefined;
  });
  const title = kind === 'chapters' ? t('access.chapters') : t('access.quizzes');
  return (
    <section ref={sectionRef} className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      <p className={styles.text}>{t('access.open', { count: list.openTotal })}</p>
      {items.length === 0 ? (
        // The count above says when there is nothing; a search of a cut list that finds nothing says nothing.
        searching && list.elements.length > 0 && list.openTotal + list.otherTotal <= list.elements.length ? (
          <p className={styles.text}>{t('access.noneHere')}</p>
        ) : null
      ) : (
        <EntityList aria-label={title}>
          {items.slice(0, size).map((item) => (
            <EntityRow
              key={item.id}
              titleLevel={3}
              title={<a href={kind === 'chapters' ? links.chapter(item.id) : links.quiz(item.id)}>{item.name}</a>}
              badges={[
                item.status === 'open' ? null : (
                  <StatusBadge
                    key="status"
                    tone={item.status === 'upcoming' ? 'info' : 'neutral'}
                    label={item.status === 'upcoming' ? t('access.status.upcoming') : t('access.status.ended')}
                  />
                ),
              ]}
              meta={[
                ...item.sources.map((source) => ({
                  value: <Source key={JSON.stringify(source)} source={source} status={item.status} />,
                })),
                item.againFrom === null ? null : { value: <Again key="again" from={item.againFrom} /> },
              ]}
            />
          ))}
        </EntityList>
      )}
      {items.length > size ? (
        <p className={styles.text}>
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            onClick={() => {
              focusRef.current = size;
              setSize(size + STEP);
            }}
          >
            {t('more', { section: title })}
          </button>
        </p>
      ) : list.openTotal + list.otherTotal > list.elements.length && !searching ? (
        <p className={styles.text}>
          {t('cappedMember', { shown: list.elements.length, total: list.openTotal + list.otherTotal })}
        </p>
      ) : null}
    </section>
  );
}

function Again({ from }: { from: string }) {
  const { t } = useTranslation('people');
  const format = useFormat();
  return <span>{t('access.again', { date: format.date(from) })}</span>;
}

/** One source in words: the course it comes from, whom it is for, and the day that matters. */
function Source({ source, status }: { source: AccessSource; status: AccessItem['status'] }) {
  const { t } = useTranslation('people');
  const format = useFormat();
  const [now] = useState(() => Date.now());
  const day = status === 'upcoming' ? source.validFrom : source.validTo;
  const dated = {
    open: (date: string) => t('access.day.open', { date }),
    upcoming: (date: string) => t('access.day.upcoming', { date }),
    ended: (date: string) => t('access.day.ended', { date }),
  };
  // A grant that takes over later says from when, with its end in the same bracket.
  const from =
    status === 'open' && source.validFrom !== null && Date.parse(source.validFrom) > now ? source.validFrom : null;
  const when =
    from === null
      ? day === null
        ? null
        : dated[status](format.date(day))
      : day === null
        ? dated.upcoming(format.date(from))
        : t('access.day.span', { from: format.date(from), to: format.date(day) });
  return (
    <span className={styles.source}>
      {source.courseId ? (
        <>
          {t('access.course')} <a href={links.course(source.courseId)}>{source.courseName ?? t('access.unnamed')}</a>
          {source.courseDraft ? ` (${t('access.draftCourse')})` : ''}
          {': '}
        </>
      ) : null}
      {source.kind === 'group' ? (
        source.groupName === null ? (
          t('access.deletedGroup')
        ) : (
          <>
            {t('access.group')} <a href={links.group(source.groupId ?? '')}>{source.groupName}</a>
          </>
        )
      ) : source.kind === 'everyone' ? (
        t('access.everyone')
      ) : source.kind === 'person' ? (
        t('access.person')
      ) : (
        t('access.noChapter')
      )}
      {when === null ? null : ` (${when})`}
    </span>
  );
}
