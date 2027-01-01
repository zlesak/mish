import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { failureOutcome, isApiError } from '@mish/api-client';
import { useConfirmedWrite } from '@mish/access';
import {
  deleteChapterAccessGrant,
  getListChapterAccessGrantsQueryKey,
  listChapterAccessGrants,
  useListChapterAccessGrants,
  type Chapter,
  type ChapterAccessGrant,
} from '@mish/api-client/chapters';
import { useAuth } from '@mish/auth';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus, LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { intervalLabel, isRemovable, needsGrantWarning, targetLabel } from './access-grants';
import { COURSE_GROUPS_HREF } from '@mish/course-context';
import { useViewer } from '../common/viewer';
import { LinkReachNote } from './LinkReachNote';
import styles from './AccessPanel.module.css';

// The form (selects, the student picker, the date fields) loads when "Přidat zpřístupnění" is first opened: the panel
// itself is a chunk that only a manager of the chapter downloads, and the form is not needed to read the list.
const AccessForm = lazyRetry(() => import('@mish/access/form'));

const isInherited = (error: unknown) => isApiError(error) && error.status === 409 && error.code === 'GRANT_INHERITED';
const isGone = (error: unknown) => isApiError(error) && error.status === 404;

/** The limit of a refused grant over it (422 ACCESS_GRANT_LIMIT); null for any other failure. */
const grantLimit = (error: unknown): number | null => {
  const limit =
    isApiError(error) && error.status === 422 ? error.errors?.find((e) => e.code === 'ACCESS_GRANT_LIMIT') : undefined;
  return limit ? Number(limit.params?.['max'] ?? 500) : null;
};

/**
 * "Zpřístupnění" of a chapter (#120, V11-8): who may read it, add and remove (the owner teacher and the admin, the
 * page is only rendered for them and the API decides anyway, CRS-019). The page holds no access logic: it shows what
 * `listChapterAccessGrants` returns and sends what the manager chose.
 */
export default function AccessPanel({ chapter }: { chapter: Chapter }) {
  const { t } = useTranslation('access');
  const format = useFormat();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const chapterId = chapter.id ?? '';
  const grants = useListChapterAccessGrants(chapterId, { query: { enabled: chapterId !== '' } });
  const [adding, setAdding] = useState(false);
  const removal = useConfirmedWrite<ChapterAccessGrant>();
  const { target: removing, setTarget: setRemoving, error: removeError, setError: setRemoveError } = removal;
  // Where the keyboard goes when what had it (the closed form, the removed row) is gone: the heading, or the add button.
  const refocusRef = useRef<null | 'heading' | 'add'>(null);
  const [focusTick, setFocusTick] = useState(0);
  const askFocus = (target: 'heading' | 'add') => {
    refocusRef.current = target;
    setFocusTick((tick) => tick + 1);
  };
  const { user } = useAuth();
  const { isAdmin } = useViewer();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (refocusRef.current)
      (refocusRef.current === 'heading' ? headingRef.current : document.getElementById('access-add'))?.focus();
    refocusRef.current = null;
  }, [focusTick]);
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const retryFocus = useRetryFocus(grants.isSuccess, grants.isError, headingRef);
  // Names of students chosen on this page, for a grant the server has not named yet (#389: it sends `userName`).
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());

  const reload = () => queryClient.invalidateQueries({ queryKey: getListChapterAccessGrantsQueryKey(chapterId) });

  const labelOf = (grant: ChapterAccessGrant) => targetLabel(t, grant, names.get(grant.target.userId ?? ''));

  const closeRemove = () => {
    // The row left the list while the dialog was open: its button cannot take the keyboard back.
    if (removing && (grants.isError || !grants.data?.some((g) => g.id === removing.id))) askFocus('heading');
    setRemoving(null);
    setRemoveError('');
  };
  const confirmRemove = () =>
    removal.write(t('offline'), ({ id }) => {
      /** `gone`: the server holds no such grant and did not say that this press removed it. */
      const removed = async (gone: boolean) => {
        showToast(gone ? { tone: 'info', title: t('remove.gone') } : { tone: 'success', title: t('remove.done') });
        setRemoving(null);
        setRemoveError('');
        await reload();
        askFocus('heading');
      };
      return {
        send: () => deleteChapterAccessGrant(chapterId, id),
        // A 404 is also the answer to whoever may no longer see the chapter: the list tells which it is.
        unsure: (failure) => isGone(failure) || failureOutcome(failure) === 'unanswered',
        holds: async () => {
          // #679: the list is read again; without the grant there, it was removed.
          // eslint-disable-next-line mish/no-dropped-rejection -- without the list the outcome is said to be unknown below
          const found = await listChapterAccessGrants(chapterId).catch(() => undefined);
          return !!found && !found.some((g) => g.id === id);
        },
        done: (answer) => removed('lost' in answer && isGone(answer.lost)),
        unknown: (failure) => {
          if (isGone(failure)) return setRemoveError(problemText(failure));
          setRemoveError(`${t('remove.unknown')}. ${t('retrySafe')}`);
          void reload();
        },
        // An inherited grant is never offered, but a stale list may still ask: the server's word wins (CRS-016…019).
        refused: (failure) => setRemoveError(isInherited(failure) ? t('remove.inherited') : problemText(failure)),
      };
    });

  const list = grants.data ?? [];
  return (
    <section className={styles.panel} aria-labelledby="access-title">
      <h2 id="access-title" ref={headingRef} tabIndex={-1} className={styles.title}>
        {t('title')}
      </h2>
      <p className={styles.intro}>{t('intro')}</p>

      {grants.isPending ? (
        <div className={styles.slot}>
          <Skeleton label={t('loading')} rows={2} />
        </div>
      ) : grants.isError ? (
        <Notification
          tone="danger"
          title={t('error')}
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
      ) : (
        <>
          {needsGrantWarning(chapter.state, list) ? (
            <Notification tone="warning" title={t('warning.title')}>
              {t('warning.text')}
            </Notification>
          ) : null}
          <LinkReachNote chapter={chapter} grants={list} />
          {list.length === 0 ? (
            <p>
              <strong>{t('empty.title')}.</strong> {t('empty.text')}
            </p>
          ) : (
            <ul className={styles.rows} aria-label={t('list')}>
              {list.map((grant) => (
                <li key={grant.id} className={styles.row}>
                  <div className={styles.main}>
                    <p className={styles.target}>{labelOf(grant)}</p>
                    <p className={styles.meta}>
                      <span>{intervalLabel(t, format, grant)}</span>
                      <StatusBadge
                        tone={grant.active ? 'success' : 'neutral'}
                        label={grant.active ? t('status.active') : t('status.inactive')}
                      />
                      <span>{grant.origin.type === 'direct' ? t('origin.direct') : t('origin.course')}</span>
                    </p>
                  </div>
                  {isRemovable(grant) ? (
                    <Button
                      variant="quiet"
                      aria-label={t('remove.label', { target: labelOf(grant) })}
                      onPress={() => setRemoving(grant)}
                    >
                      {t('remove.button')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className={styles.toolbar}>
        <Button
          id="access-add"
          variant="quiet"
          aria-expanded={adding}
          aria-controls="access-form"
          onPress={() => setAdding(!adding)}
        >
          {t('add.title')}
        </Button>
      </div>
      {adding ? (
        <LazySection name={t('add.title')} fallback={<Skeleton label={t('loading')} rows={2} />}>
          <AccessForm
            id="access-form"
            chapterId={chapterId}
            groupsHref={COURSE_GROUPS_HREF}
            known={grants.data}
            userId={user?.id}
            onUnanswered={() => void reload()}
            describeError={(error) => {
              const max = grantLimit(error);
              return max === null ? null : t('add.limit', { max });
            }}
            onAdded={(userId, name) => {
              if (userId && name) setNames((current) => new Map(current).set(userId, name));
              setAdding(false);
              askFocus('add');
              void reload();
            }}
          />
        </LazySection>
      ) : null}

      <LazyDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && closeRemove()}
        role="alertdialog"
        title={t('remove.title')}
        closeLabel={t('remove.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={closeRemove}>
              {t('remove.cancel')}
            </Button>
            <Button isPending={removal.pending} pendingLabel={t('remove.pending')} onPress={confirmRemove}>
              {t('remove.confirm')}
            </Button>
          </>
        )}
      >
        {removing ? <p>{t('remove.target', { target: labelOf(removing) })}</p> : null}
        <p>{t('remove.text')}</p>
        {/* Another teacher's group (CRS-019): whose it is, and that a teacher cannot grant to it again. */}
        {removing?.target.type === 'group' && removing.groupOwnerName !== undefined && !isAdmin ? (
          <p>
            {removing.groupOwnerName
              ? t('remove.foreignGroup', { owner: removing.groupOwnerName })
              : t('remove.foreignGroupUnknown')}
          </p>
        ) : null}
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
