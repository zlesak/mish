import { keepPreviousData } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useListChapters } from '@mish/api-client/chapters';
import { useListCourses, useListGroups, type Group } from '@mish/api-client/courses';
import { useListModels } from '@mish/api-client/models';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { links } from '../dashboard/links';
import actions from '../layout/actions.module.css';
import styles from './People.module.css';

const STEP = 20;
/** The largest page of a listing: what is handed over leaves the list, so the rest comes up. */
const MAX = 100;

interface Row {
  id: string;
  name: string;
  href: string;
  draft?: boolean;
  note?: string;
}

/** The part of a listing's query a section reads. */
interface Listing {
  rows: Row[] | undefined;
  total: number;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<{ isError: boolean }>;
}

const query = { retry: false, placeholderData: keepPreviousData } as const;

/** One section: an existing listing filtered by the person, with its own loading, empty and failed state. */
function Section({
  title,
  list,
  size,
  onMore,
  membership = false,
}: {
  title: string;
  list: Listing;
  size: number;
  onMore: () => void;
  /** A membership is not handed over: the note of a cut list does not speak of it. */
  membership?: boolean;
}) {
  const { t } = useTranslation('people');
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retry = useRetryFocus(!list.isError && list.rows !== undefined, list.isError, headingRef);
  const sectionRef = useRef<HTMLElement>(null);
  /** "Show more" was pressed with this many rows shown: the keyboard goes to the first new one, never to <body>. */
  const pressedRef = useRef<{ shown: number; button: HTMLElement }>(undefined);
  useLayoutEffect(() => {
    if (!pressedRef.current) return;
    const { shown, button } = pressedRef.current;
    const arrived = (list.rows?.length ?? 0) > shown;
    if (!arrived && !list.isError && list.isFetching) return;
    pressedRef.current = undefined;
    // The reader has moved on meanwhile: the keyboard stays where they are.
    if (document.activeElement !== button && document.activeElement !== document.body) return;
    const first = arrived ? sectionRef.current?.querySelectorAll<HTMLElement>('li a')[shown] : undefined;
    (first ?? headingRef.current)?.focus();
  });
  let body: ReactNode;
  if (list.isError)
    body = (
      <Notification
        tone="danger"
        title={t('error.title', { section: title })}
        action={
          <button
            type="button"
            id={retry.retryId}
            className={`${actions.button} ${actions.secondary}`}
            onClick={(event) => retry.arm(event.currentTarget, list.refetch())}
          >
            {t('error.retry')}
          </button>
        }
      >
        {t('error.text')}
      </Notification>
    );
  else if (list.rows === undefined) body = <Skeleton label={t('loading', { section: title })} rows={2} />;
  else if (list.rows.length === 0) body = <p className={styles.text}>{t('empty')}</p>;
  else
    body = (
      <>
        <p className={styles.text}>{t('count', { count: list.total })}</p>
        <EntityList aria-label={title} busy={list.isFetching}>
          {list.rows.map((row) => (
            <EntityRow
              key={row.id}
              titleLevel={3}
              title={<a href={row.href}>{row.name}</a>}
              badges={[row.draft ? <StatusBadge key="draft" tone="warning" label={t('draft')} /> : null]}
              meta={row.note ? [{ value: row.note }] : []}
            />
          ))}
        </EntityList>
        {/* While the last rows load, the button stays: the note speaks only of what has arrived. */}
        {list.total <= list.rows.length ? null : size < MAX || list.isFetching ? (
          <p className={styles.text}>
            <button
              type="button"
              className={`${actions.button} ${actions.secondary}`}
              onClick={(event) => {
                pressedRef.current = { shown: list.rows?.length ?? 0, button: event.currentTarget };
                onMore();
              }}
            >
              {t('more', { section: title })}
            </button>
          </p>
        ) : (
          <p className={styles.text}>
            {membership
              ? t('cappedMember', { shown: list.rows.length, total: list.total })
              : t('capped', { shown: list.rows.length, total: list.total })}
          </p>
        )}
      </>
    );
  return (
    <section ref={sectionRef} className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      {body}
    </section>
  );
}

type Items<E> = {
  data?: { total?: number; elements?: E[] } | undefined;
} & Pick<Listing, 'isError' | 'isFetching' | 'refetch'>;

const listing = <E,>(q: Items<E>, row: (item: E) => Row): Listing => ({
  rows: q.data ? (q.data.elements ?? []).map(row) : undefined,
  total: q.data?.total ?? 0,
  isError: q.isError,
  isFetching: q.isFetching,
  refetch: q.refetch,
});

/** How many rows a section asks for, and its "show more". */
function useShown() {
  const [size, setSize] = useState(STEP);
  return { size, onMore: () => setSize((n) => Math.min(n + STEP, MAX)) };
}

/** What the person owns, then the groups they are in (#1061): the listings' own access rules, filtered by the person. */
export function Belongings({ personId }: { personId: string }) {
  const { t } = useTranslation('people');
  const owner = { ownerId: [personId] };
  const chapters = useShown();
  const models = useShown();
  const quizzes = useShown();
  const courses = useShown();
  const groups = useShown();
  const member = useShown();
  const chapterList = useListChapters({ ...owner, size: chapters.size }, { query });
  const modelList = useListModels({ ...owner, size: models.size }, { query });
  const quizList = useListQuizzes({ ...owner, size: quizzes.size }, { query });
  const courseList = useListCourses({ ...owner, size: courses.size }, { query });
  const groupList = useListGroups({ ...owner, size: groups.size }, { query });
  const memberList = useListGroups({ memberId: [personId], size: member.size }, { query });
  const groupRow = (g: Group): Row => ({
    id: g.id ?? '',
    name: g.name ?? '',
    href: links.group(g.id ?? ''),
    ...(g.source === 'moodle' ? { note: t('moodle') } : {}),
  });
  return (
    <>
      <Section
        title={t('section.chapters')}
        {...chapters}
        list={listing(chapterList, (c) => ({
          id: c.id ?? '',
          name: c.name ?? '',
          href: links.chapter(c.id ?? ''),
          draft: c.state === 'draft',
        }))}
      />
      <Section
        title={t('section.models')}
        {...models}
        list={listing(modelList, (m) => ({
          id: m.id ?? '',
          name: m.name ?? '',
          href: links.model(m.id ?? ''),
          draft: m.state === 'draft',
        }))}
      />
      <Section
        title={t('section.quizzes')}
        {...quizzes}
        list={listing(quizList, (z) => ({
          id: z.id ?? '',
          name: z.name ?? '',
          href: links.quiz(z.id ?? ''),
          draft: z.state === 'draft',
        }))}
      />
      <Section
        title={t('section.courses')}
        {...courses}
        list={listing(courseList, (k) => ({
          id: k.id ?? '',
          name: k.name ?? '',
          href: links.editCourse(k.id ?? ''),
          draft: k.state === 'draft',
          note: t('owners', { count: k.ownerIds?.length ?? 1 }),
        }))}
      />
      <Section title={t('section.groups')} {...groups} list={listing(groupList, groupRow)} />
      <Section title={t('section.member')} {...member} membership list={listing(memberList, groupRow)} />
    </>
  );
}
