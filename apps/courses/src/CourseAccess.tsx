import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import { useConfirmedWrite, useListFocus } from '@mish/access';
import {
  createCourseAccessGrant,
  deleteCourseAccessGrant,
  getListCourseAccessGrantsQueryKey,
  listCourseAccessGrants,
  type CourseAccessGrant,
  type CourseChapter,
} from '@mish/api-client/courses';
import { useFormat, usePartialNote, useTranslation } from '@mish/i18n';
import { useViewer } from './common/viewer';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus, LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from './common/problem';
import { unanswered } from './common/unanswered';
import { useCourseGrants } from './courseGrants';
import { gives, isOver } from './order';
import styles from './courses.module.css';

// The same form as a chapter's "Přidat zpřístupnění" (@mish/access, its own chunk, loaded when first opened).
const AccessForm = lazyRetry(() => import('@mish/access/form'));

const ADD_ID = 'course-access-add';
const removeId = (grantId: string) => `course-access-remove-${grantId}`;
const grantId = (grant: CourseAccessGrant) => grant.id;

const grantLimit = (error: unknown) =>
  isApiError(error) && error.status === 422 && error.errors?.find((e) => e.code === 'ACCESS_GRANT_LIMIT');

/**
 * "Zpřístupnění kurzu" (CRS-005, CRS-035): a course grant becomes an inherited grant of every chapter of the course
 * its creator owns or has a right to (ADR 0010 R100; an admin's grant: every chapter); the others keep their owners'
 * grants (Q13 no). Each grant says how many of the course's saved chapters it reaches ("Platí pro 5 ze 7 kapitol",
 * CRS-039) and which not. The chapters' grants are written by a consumer after the save, so a change shows in the
 * chapters within moments.
 */
export function CourseAccess({
  courseId,
  draft = false,
  chapters = [],
  groupsHref,
  onChanged,
}: {
  courseId: string;
  /** The saved course is a draft: students do not see it yet. */
  draft?: boolean;
  /** "Založit skupinu" of the form (no group yet): the groups page of this remote (#457). */
  groupsHref: string;
  /** The course's saved chapters (names of the unreached ones, and the M of "N z M"). */
  chapters?: readonly CourseChapter[];
  onChanged: () => void;
}) {
  const { t } = useTranslation('courses');
  const format = useFormat();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const { isAdmin, user } = useViewer();
  const partialNote = usePartialNote();
  const [adding, setAdding] = useState(false);
  const [now] = useState(() => Date.now());
  const removal = useConfirmedWrite<CourseAccessGrant>();
  const { target: removing, setTarget: setRemoving, error: removeError, setError: setRemoveError } = removal;
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const { grants, fresh, knownGroups, groupsRead, targetLabel, isForeignGroup } = useCourseGrants(courseId, names);
  // The removed row takes the "Odebrat" the dialog would return focus to (useListFocus). React Aria's own return (a
  // frame after the dialog closes) only acts on <body>, so it does not fight this. When the list cannot be reloaded,
  // its error notice replaces the rows: the add button.
  const markRemoved = useListFocus(grants.data, {
    idOf: grantId,
    buttonId: removeId,
    fallbackId: ADD_ID,
    failed: grants.isError,
    // The list may have lost the row while the dialog was still open.
    also: removing,
  });
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(grants.isSuccess, grants.isError, headingRef);

  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: getListCourseAccessGrantsQueryKey(courseId) });
    onChanged();
  };

  const intervalLabel = (grant: CourseAccessGrant) => {
    const from = grant.validFrom ? format.date(grant.validFrom) : null;
    const to = grant.validTo ? format.date(grant.validTo) : null;
    if (from && to) return t('access.interval.range', { from, to });
    if (from) return t('access.interval.from', { from });
    if (to) return t('access.interval.to', { to });
    return t('access.interval.always');
  };

  // CRS-044: who gave the access, whenever it isn't the person looking; an admin is not named.
  const byOther = (grant: CourseAccessGrant) => !!grant.creatorId && grant.creatorId !== user?.id;
  const giverValues = (grant: CourseAccessGrant) => ({
    name: grant.creatorName ?? '',
    tail: (grant.creatorId ?? '').slice(-6),
  });
  // The row's own line; an admin's grant already says so (`access.byAdmin`).
  const giverLine = (grant: CourseAccessGrant) => {
    if (!byOther(grant) || grant.createdByAdmin) return '';
    return grant.creatorName
      ? t('access.giver.named', giverValues(grant))
      : t('access.giver.unknown', giverValues(grant));
  };
  // What tells a grant from the others: its target and, when someone else gave it, the giver, inside one sentence.
  const grantLabel = (grant: CourseAccessGrant) => {
    const target = targetLabel(grant);
    if (!byOther(grant)) return target;
    if (grant.createdByAdmin) return t('access.giver.ofAdmin', { target });
    return grant.creatorName
      ? t('access.giver.ofNamed', { target, ...giverValues(grant) })
      : t('access.giver.ofUnknown', { target, ...giverValues(grant) });
  };

  // CRS-039: "Platí pro N z M kapitol" when the grant misses some of the course's chapters (an admin's never does).
  // Nothing is said of the reach while the grants are being read again: the old answer is of other chapters.
  const split = (grant: CourseAccessGrant) => {
    const current = fresh?.find((g) => g.id === grant.id);
    if (!current) return { reached: [], unreached: [] };
    const ids = new Set(current.unreachedChapterIds ?? []);
    return {
      reached: chapters.filter((c) => !ids.has(c.chapterId)),
      unreached: chapters.filter((c) => ids.has(c.chapterId)),
    };
  };
  const reachLabel = (grant: CourseAccessGrant) => {
    const { reached, unreached } = split(grant);
    if (unreached.length === 0) return '';
    return t('access.reach.count', { reached: reached.length, total: chapters.length });
  };
  const nameList = (list: readonly CourseChapter[]) => list.map((c) => c.name.trim() || t('common.unnamed')).join(', ');
  const unreachedNames = (grant: CourseAccessGrant) => nameList(split(grant).unreached);
  /** What removing the grant takes from its target, of the saved chapters. */
  const removalLines = (grant: CourseAccessGrant) => {
    const current = fresh?.find((g) => g.id === grant.id);
    if (!current) return [];
    if (isOver(current, now)) return [t('access.remove.over')];
    const given = chapters.map((c) => ({ chapter: c, ...gives(c, [current], now) }));
    const names = (when: 'now' | 'later') => nameList(given.filter((g) => g.when === when).map((g) => g.chapter));
    const lines = names('now') ? [t('access.remove.chapters', { names: names('now') })] : [];
    if (names('later'))
      lines.push(t('access.remove.later', { date: format.date(current.validFrom!), names: names('later') }));
    return lines;
  };

  const closeRemove = () => {
    // The row left the list while the dialog was open: its button cannot take the keyboard back.
    if (removing && (grants.isError || !grants.data?.some((g) => g.id === removing.id)))
      markRemoved({ id: removing.id, at: -1 });
    setRemoving(null);
  };

  const confirmRemove = () =>
    removal.write(t('left.offline'), ({ id }) => {
      /** `gone`: the server holds no such grant and did not say that this press removed it. */
      const removed = async (gone: boolean) => {
        markRemoved({ id, at: (grants.data ?? []).findIndex((g) => g.id === id) });
        showToast(
          gone ? { tone: 'info', title: t('access.remove.gone') } : { tone: 'success', title: t('access.remove.done') },
        );
        setRemoving(null);
        await reload();
      };
      // A 404 is also the answer to whoever may no longer see the course: the list tells which it is.
      const isGone = (error: unknown) => isApiError(error) && error.status === 404;
      return {
        send: () => deleteCourseAccessGrant(courseId, id),
        unsure: (error) => isGone(error) || unanswered(error),
        holds: async () => {
          // #679: the list is read again; without the grant there, it was removed.
          // eslint-disable-next-line mish/no-dropped-rejection -- without the list the outcome is said to be unknown below
          const found = await listCourseAccessGrants(courseId).catch(() => undefined);
          return !!found && !found.some((g) => g.id === id);
        },
        done: (answer) => removed('lost' in answer && isGone(answer.lost)),
        unknown: (error) => {
          if (isGone(error)) return setRemoveError(problemText(error));
          setRemoveError(`${t('access.remove.unknown')}. ${t('left.checkState')}`);
          void reload();
        },
        refused: (error) => setRemoveError(problemText(error)),
      };
    });

  const list = grants.data ?? [];
  // Only when a grant's group was not found and pages were left unread.
  const namesNote = list.some((g) => g.target.type === 'group' && !knownGroups.some((k) => k.id === g.target.groupId))
    ? partialNote('groupNames', groupsRead)
    : undefined;
  return (
    <section className={styles.card} aria-labelledby="course-access-title">
      <h2 id="course-access-title" ref={headingRef} tabIndex={-1} className={styles.cardTitle}>
        {t('access.title')}
      </h2>
      {/* CRS-035: the grant an admin makes spreads to every chapter of the course; a teacher's to her own and shared. */}
      <p className={styles.muted}>{isAdmin ? t('access.introAdmin') : t('access.intro')}</p>
      {draft ? <p className={styles.muted}>{t('access.draft')}</p> : null}
      {/* It stands below the save bar, and nothing in it waits for "Uložit kurz". */}
      <p className={styles.atOnce}>
        {t('access.savedAtOnce')} {t('access.delay')}
      </p>
      {grants.isPending ? (
        <Skeleton label={t('access.loading')} rows={2} />
      ) : grants.isError ? (
        <Notification
          tone="danger"
          title={t('access.error')}
          action={
            <Button
              id={retryFocus.retryId}
              variant="secondary"
              onPress={(event) => retryFocus.arm(event.target, grants.refetch())}
            >
              {t('retry')}
            </Button>
          }
        >
          {problemText(grants.error)}
        </Notification>
      ) : list.length === 0 ? (
        <p>
          <strong>{t('access.empty.title')}.</strong> {t('access.empty.text')}
        </p>
      ) : (
        <ul className={styles.rows} aria-label={t('access.list')}>
          {list.map((grant) => (
            <li key={grant.id} className={styles.row}>
              <div className={styles.main}>
                <p className={styles.rowTitle}>{targetLabel(grant)}</p>
                <p className={styles.meta}>
                  <span>{intervalLabel(grant)}</span>
                  {grant.createdByAdmin ? <span>{t('access.byAdmin')}</span> : null}
                  {giverLine(grant) ? <span>{giverLine(grant)}</span> : null}
                  {reachLabel(grant) ? <span>{reachLabel(grant)}</span> : null}
                </p>
                {unreachedNames(grant) ? (
                  <p className={styles.meta}>{t('access.reach.unreached', { names: unreachedNames(grant) })}</p>
                ) : null}
              </div>
              <Button
                id={removeId(grant.id)}
                variant="quiet"
                aria-label={t('access.remove.label', { target: grantLabel(grant) })}
                onPress={() => {
                  setRemoveError('');
                  setRemoving(grant);
                }}
              >
                {t('access.remove.button')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {namesNote ? <p className={styles.muted}>{namesNote}</p> : null}
      <p className={styles.muted}>{t('people.progress')}</p>
      <div className={styles.actions}>
        <Button
          id={ADD_ID}
          variant="quiet"
          aria-expanded={adding}
          aria-controls="course-access-form"
          onPress={() => setAdding(!adding)}
        >
          {t('access.add')}
        </Button>
      </div>
      {adding ? (
        <LazySection fallback={<Skeleton label={t('access.loading')} rows={2} />}>
          <AccessForm
            id="course-access-form"
            groupsHref={groupsHref}
            create={(input, options) => createCourseAccessGrant(courseId, input, options)}
            list={() => listCourseAccessGrants(courseId)}
            known={grants.data}
            userId={user?.id}
            onUnanswered={() => void reload()}
            describeError={(error) => {
              const limit = grantLimit(error);
              return limit ? t('errors.ACCESS_GRANT_LIMIT', { max: Number(limit.params?.['max'] ?? 500) }) : null;
            }}
            onAdded={(userId, name) => {
              if (userId && name) setNames((current) => new Map(current).set(userId, name));
              setAdding(false);
              document.getElementById(ADD_ID)?.focus();
              void reload();
            }}
          />
        </LazySection>
      ) : null}

      <LazyDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && closeRemove()}
        role="alertdialog"
        title={t('access.remove.title')}
        closeLabel={t('access.remove.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={closeRemove}>
              {t('access.remove.cancel')}
            </Button>
            <Button isPending={removal.pending} pendingLabel={t('access.remove.pending')} onPress={confirmRemove}>
              {t('access.remove.confirm')}
            </Button>
          </>
        )}
      >
        {removing ? <p>{t('access.remove.target', { target: grantLabel(removing) })}</p> : null}
        <p>{t('access.remove.text')}</p>
        {removing ? removalLines(removing).map((line) => <p key={line}>{line}</p>) : null}
        {removing && isForeignGroup(removing) ? <p>{t('access.remove.foreignGroup')}</p> : null}
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
