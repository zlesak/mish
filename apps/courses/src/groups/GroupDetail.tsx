import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import {
  deleteGroup,
  getGetGroupQueryKey,
  getGroup,
  updateGroup,
  useGetGroup,
  type Group,
} from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { LeaveGuardDialog, useIsOpen, useLeaveGuard } from '@mish/ui/leave-guard';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification, usePageRetryFocus, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { unanswered } from '../common/unanswered';
import { hrefs } from '../routes';
import { JoinCodeSection } from './JoinCodeSection';
import { MembersSection } from './MembersSection';
import links from '../common/links.module.css';
import styles from './groups.module.css';

/** A group that is not there for this teacher: unknown, deleted, or another teacher's (404, CRS-019), or malformed. */
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404].includes(error.status);

/** The values of the form and the version they were read with. */
const fieldsOf = (group: Group) => ({
  name: group.name ?? '',
  description: group.description ?? '',
  version: group.version ?? 1,
});

type Fields = ReturnType<typeof fieldsOf>;

/** The field says nothing against the newer value: unchanged there, or here the same as there. */
const agrees = (typed: string, was: string, now: string) => now === was || typed.trim() === now;

/** `/courses/groups/:groupId`: name, members and the join code of one group (V11-8, #120). */
export function GroupDetailPage(props: RemoteAppProps) {
  const { t } = useTranslation('groups');
  return (
    <SignedIn Page={props.Page} title={t('detail.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const { groupId = '' } = useParams();
  const query = useGetGroup(groupId);
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.isSuccess, query.isError);

  if (query.isPending)
    return (
      <Page title={t('detail.title')}>
        <Skeleton label={t('detail.loading')} rows={5} />
      </Page>
    );
  // A failed reload in the background keeps the form and what was typed in it, unless the group is gone (#604).
  if (query.isError && (!query.data || isMissing(query.error))) {
    const missing = isMissing(query.error);
    return (
      <Page title={t('detail.errorTitle')}>
        <div className={styles.page}>
          <p>{missing ? t('detail.missing') : problemText(query.error)}</p>
          <div className={styles.actions}>
            <Link className={links.primaryLink} to={hrefs.groups(basePath)}>
              {t('detail.backToList')}
            </Link>
            {missing ? null : (
              <Button
                variant="secondary"
                id={retryFocus.retryId}
                onPress={(event) => retryFocus.arm(event.target, query.refetch())}
              >
                {t('detail.retry')}
              </Button>
            )}
          </div>
        </div>
      </Page>
    );
  }
  // The form stays when a reload fails, and says that what it shows may be old.
  const stale = query.isError ? (
    <Notification
      tone="warning"
      title={t('detail.stale')}
      action={
        <Button
          variant="secondary"
          id={retryFocus.retryId}
          onPress={(event) => retryFocus.arm(event.target, query.refetch())}
        >
          {t('detail.retry')}
        </Button>
      }
    >
      {problemText(query.error)}
    </Notification>
  ) : null;
  // Keyed: another group gets its own form, and a request of this one does not move its reader (#584).
  return <Detail key={query.data.id} {...props} group={query.data} stale={stale} />;
}

function Detail({ Page, basePath, group, stale }: RemoteAppProps & { group: Group; stale: ReactNode }) {
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // #584: a request can outlive the page. Its end then moves nobody, and a message with the group's name says it.
  const isOpen = useIsOpen();
  const groupId = group.id ?? '';
  // A group synchronised from Moodle (#121) is not changed by hand: the API says 409 GROUP_SYNCED; nothing is offered.
  const manual = group.source !== 'moodle';
  // #604: what the fields were filled from, with its version: a save sends that version, never a newer one that a
  // reload brought for fields the form does not show.
  const [base, setBase] = useState<Fields>(() => fieldsOf(group));
  const [name, setName] = useState(base.name);
  const [description, setDescription] = useState(base.description);
  const [nameError, setNameError] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  // What the running save has sent.
  const [sent, setSent] = useState<Pick<Fields, 'name' | 'description'> | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [conflictError, setConflictError] = useState('');
  const [loading, setLoading] = useState(false);
  // The load of the stored version that may still fill the fields; closing the dialog gives it up.
  const loadRef = useRef(0);
  const [seen, setSeen] = useState(base.version);

  /** The server's group into the fields. */
  const take = (fresh: Group) => {
    const next = fieldsOf(fresh);
    setBase(next);
    setName(next.name);
    setDescription(next.description);
  };
  // A newer group arrived (a reload, maybe after a save from an earlier opening of this page). Looked at once per
  // version, so a field never changes while the author types, and not during an own request, whose answer says it.
  // Untouched fields take it; a field changed both here and there keeps the old version: saving it is a conflict.
  const newer = fieldsOf(group);
  if (!busy && newer.version > seen) {
    setSeen(newer.version);
    const fits = (typed: string, was: string, now: string) => typed === was || agrees(typed, was, now);
    if (
      newer.version > base.version &&
      fits(name, base.name, newer.name) &&
      fits(description, base.description, newer.description)
    ) {
      setBase(newer);
      if (name === base.name) setName(newer.name);
      if (description === base.description) setDescription(newer.description);
    }
  }

  // While a save runs, only what was typed since it was sent would be lost.
  const from = busy ? sent : base;
  const changed = from !== null && (name.trim() !== from.name.trim() || description.trim() !== from.description.trim());
  // Not before the redirect after a delete either.
  const guard = useLeaveGuard(manual && changed, navigate);

  const reload = () => queryClient.invalidateQueries({ queryKey: getGetGroupQueryKey(groupId) });

  const save = async () => {
    const trimmed = name.trim();
    setNameError('');
    setFailure('');
    if (!trimmed) return setNameError(t('detail.edit.required'));
    setBusy(true);
    setSent({ name: trimmed, description: description.trim() });
    // The newer version also goes with what was typed to match it after it had arrived.
    const covered =
      newer.version > base.version &&
      agrees(name, base.name, newer.name) &&
      agrees(description, base.description, newer.description);
    try {
      const saved = fieldsOf(
        await updateGroup(groupId, {
          name: trimmed,
          description: description.trim() || null,
          version: covered ? newer.version : base.version,
        }),
      );
      // The stored values with their version; text typed while the request ran stays.
      setBase(saved);
      setName((now) => (now === name ? saved.name : now));
      setDescription((now) => (now === description ? saved.description : now));
      showToast({ tone: 'success', title: t('detail.edit.done'), ...(isOpen() ? null : { description: trimmed }) });
      await reload();
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error)
          ? t('left.saveUnknown')
          : isApiError(error) && error.code === 'VERSION_CONFLICT'
            ? t('left.saveConflict')
            : t('left.notSaved');
        showToast({ tone: 'warning', title, description: trimmed });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
        // As the editors of quizzes, chapters and models: the typed text stays until the author asks for the stored one.
        setConflictError('');
        setConflict(true);
        await reload();
      } else setFailure(problemText(error));
    } finally {
      setSent(null);
      setBusy(false);
    }
  };

  const closeConflict = () => {
    loadRef.current++;
    setLoading(false);
    setConflict(false);
  };

  const loadCurrent = async () => {
    const load = ++loadRef.current;
    setLoading(true);
    setConflictError('');
    try {
      const fresh = await getGroup(groupId);
      if (load !== loadRef.current) return;
      take(fresh);
      closeConflict();
      await reload();
    } catch (error) {
      if (load !== loadRef.current) return;
      setConflictError(problemText(error));
      setLoading(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setDeleteError('');
    try {
      await deleteGroup(groupId);
      const named = isOpen() ? null : { description: group.name ?? '' };
      showToast({ tone: 'success', title: t('detail.delete.done'), ...named });
      await queryClient.invalidateQueries({ queryKey: ['/api/groups'] });
      if (isOpen()) void navigate(hrefs.groups(basePath));
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error) ? t('left.deleteUnknown') : t('left.notDeleted');
        showToast({ tone: 'warning', title, description: group.name ?? '' });
      }
      setDeleteError(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={group.name || t('detail.title')}>
      <div className={styles.page}>
        {stale}
        {manual ? null : <Notification tone="info" title={t('detail.synced')} />}

        {manual ? (
          <section className={styles.card} aria-labelledby="group-edit">
            <h2 id="group-edit" className={styles.cardTitle}>
              {t('detail.edit.title')}
            </h2>
            <form
              className={styles.form}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <TextField
                label={t('detail.edit.name')}
                value={name}
                onChange={setName}
                isRequired
                maxLength={200}
                {...(nameError ? { errorMessage: nameError, isInvalid: true } : {})}
              />
              <TextField
                label={t('detail.edit.description')}
                value={description}
                onChange={setDescription}
                maxLength={2000}
              />
              {failure ? (
                <p role="alert" className={styles.error}>
                  {failure}
                </p>
              ) : null}
              <div className={styles.actions}>
                <Button
                  type="submit"
                  isPending={busy && !deleting && !conflict}
                  pendingLabel={t('detail.edit.pending')}
                >
                  {t('detail.edit.submit')}
                </Button>
                <Button
                  variant="secondary"
                  onPress={() => {
                    setDeleteError('');
                    setDeleting(true);
                  }}
                >
                  {t('detail.delete.button')}
                </Button>
              </div>
            </form>
          </section>
        ) : null}

        <MembersSection group={group} manual={manual} onChanged={reload} />
        {manual ? <JoinCodeSection group={group} onChanged={reload} /> : null}

        <p className={styles.back}>
          <Link className={links.quietLink} to={hrefs.groups(basePath)}>
            {t('detail.backToList')}
          </Link>
        </p>
      </div>

      <LazyDialog
        isOpen={conflict}
        onOpenChange={(open) => !open && closeConflict()}
        role="alertdialog"
        title={t('detail.edit.conflict.title')}
        closeLabel={t('detail.edit.conflict.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={closeConflict}>
              {t('detail.edit.conflict.back')}
            </Button>
            <Button isPending={loading} pendingLabel={t('detail.loading')} onPress={() => void loadCurrent()}>
              {t('detail.edit.conflict.reload')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.edit.conflict.text')}</p>
        <p>{t('detail.edit.conflict.reloadNote')}</p>
        {conflictError ? <p role="alert">{conflictError}</p> : null}
      </LazyDialog>

      <LazyDialog
        isOpen={deleting}
        onOpenChange={(open) => !open && setDeleting(false)}
        role="alertdialog"
        title={t('detail.delete.title')}
        closeLabel={t('detail.delete.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setDeleting(false)}>
              {t('detail.delete.cancel')}
            </Button>
            <Button
              isPending={busy && deleting}
              pendingLabel={t('detail.delete.pending')}
              onPress={() => void remove()}
            >
              {t('detail.delete.confirm')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.delete.text', { name: group.name ?? '' })}</p>
        {deleteError ? <p role="alert">{deleteError}</p> : null}
      </LazyDialog>

      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('detail.leave.title')}
        text={t('detail.leave.text')}
        closeLabel={t('detail.leave.close')}
        stayLabel={t('detail.leave.stay')}
        leaveLabel={t('detail.leave.leave')}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
    </Page>
  );
}
