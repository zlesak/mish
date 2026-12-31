import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useLocation } from 'react-router';
import { isApiError, nextVersion, sendSave, type LostSave, useTakesLong, useAction } from '@mish/api-client';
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
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Button } from '@mish/ui/button';
import { Notification, usePageRetryFocus, LazyDialog } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { ConflictDialog } from '../common/ConflictDialog';
import { dropGroupLists, reloadGroup, reloadGroupLists } from '../common/copies';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { unanswered } from '../common/unanswered';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { ChangeOwner } from './ChangeOwner';
import { JoinCodeSection } from './JoinCodeSection';
import { MembersSection } from './MembersSection';
import links from '../common/links.module.css';
import styles from './groups.module.css';
import { isServerFault } from '@mish/api-client';

/** A group that is not there for this teacher: unknown, deleted, or another teacher's (404, CRS-019), or malformed. */
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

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
  // #764: the save that led here (useLeaveGuard's `release`); only for a while, the history entry keeps its state.
  const savedAt = (useLocation().state as { savedAt?: number } | null)?.savedAt;
  const [openedAt] = useState(Date.now);

  if (query.isPending)
    return (
      <Page title={t('detail.title')}>
        <Skeleton label={t('detail.loading')} rows={5} />
      </Page>
    );
  // A failed reload in the background keeps the form and what was typed in it, also when the group is gone (#604).
  if (query.isError && !query.data) {
    if (isMissing(query.error))
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          focusHeading
          classes={{ primary: links.primaryLink, secondary: links.quietLink }}
          back={[{ to: hrefs.groups(basePath), label: t('detail.backToList') }]}
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('detail.errorTitle')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('detail.retry')}
            </Button>
            <Link className={links.quietLink} to={hrefs.groups(basePath)}>
              {t('detail.backToList')}
            </Link>
          </>
        }
        error={query.error}
      >
        {savedAt !== undefined && openedAt - savedAt < 5 * 60_000 ? <p>{t('detail.savedUnread')}</p> : null}
      </StatePage>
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
      {isMissing(query.error) ? t('detail.missing') : problemText(query.error)}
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
  const { isAdmin } = useViewer();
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
  const [saving, setSaving] = useState(false);
  const removal = useAction();
  const busy = saving || removal.pending !== null;
  /** #715: a save is on its way until the server has answered; `busy` also covers the reading after it. */
  const [sending, setSending] = useState(false);
  // What the running save has sent.
  const [sent, setSent] = useState<Pick<Fields, 'name' | 'description'> | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [conflict, setConflict] = useState(false);
  /** #665: a new join code is asked for or on screen; it is shown only once. */
  const [codeAtStake, setCodeAtStake] = useState(false);
  const dropCodeRef = useRef<() => void>(null);
  /** A save without an answer: the next one first sees whether it was stored (#635). */
  const lostRef = useRef<LostSave<Group>>(undefined);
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

  // While a save runs, only what was typed since it was sent would be lost; a delete loses nothing more.
  const from = busy ? (deleting ? null : sent) : base;
  const changed = from !== null && (name.trim() !== from.name.trim() || description.trim() !== from.description.trim());
  // Not before the redirect after a delete either.
  const guard = useLeaveGuard((manual && changed) || codeAtStake, navigate, sending, conflict);
  const takesLong = useTakesLong(sending);

  const reload = () => reloadGroup(queryClient, groupId);

  const save = async () => {
    const trimmed = name.trim();
    setNameError('');
    setFailure('');
    if (!trimmed) return setNameError(t('detail.edit.required'));
    setSaving(true);
    setSending(true);
    setSent({ name: trimmed, description: description.trim() });
    // The newer version also goes with what was typed to match it after it had arrived.
    const covered =
      newer.version > base.version &&
      agrees(name, base.name, newer.name) &&
      agrees(description, base.description, newer.description);
    // #559: the listing must not show its old copy while it reads again.
    dropGroupLists(queryClient);
    try {
      const input = { name: trimmed, description: description.trim() || null };
      const read = () => getGroup(groupId);
      const opened = covered ? newer.version : base.version;
      const version = await nextVersion(read, opened, undefined, lostRef.current);
      const stored = await sendSave(
        () => updateGroup(groupId, { ...input, version }),
        read,
        {
          version,
          state: undefined,
          holds: (found) => found.name === trimmed && (found.description ?? null) === input.description,
        },
        lostRef,
      );
      const saved = fieldsOf(stored);
      // The heading takes the answer: it must not show the old name while the group is read again.
      queryClient.setQueryData<Group>(getGetGroupQueryKey(groupId), (old) =>
        old ? { ...old, name: stored.name, description: stored.description, version: stored.version } : old,
      );
      // The stored values with their version; text typed while the request ran stays.
      setBase(saved);
      setName((now) => (now === name ? saved.name : now));
      setDescription((now) => (now === description ? saved.description : now));
      setSending(false);
      guard.saved();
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
        setConflict(true);
        // Not awaited: the save is over, and leaving asks again at once.
        void reload();
      } else {
        const code = isApiError(error) ? error.code : '';
        setFailure(
          code === 'NOT_SAVED'
            ? t('detail.edit.notSaved.text')
            : code === 'SAVE_UNKNOWN'
              ? isServerFault(error)
                ? t('common:saveServerFault')
                : t('detail.edit.saveUnknown.text')
              : problemText(error),
        );
      }
    } finally {
      setSending(false);
      setSaving(false);
    }
  };

  const remove = async () => {
    setDeleteError('');
    try {
      await deleteGroup(groupId);
      // #559: the listing must not show its old copy while it reads again.
      dropGroupLists(queryClient);
      const named = isOpen() ? null : { description: group.name ?? '' };
      showToast({ tone: 'success', title: t('detail.delete.done'), ...named });
      await reloadGroupLists(queryClient);
      if (isOpen()) void navigate(hrefs.groups(basePath));
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error) ? t('left.deleteUnknown') : t('left.notDeleted');
        showToast({ tone: 'warning', title, description: group.name ?? '' });
      }
      // #638: without an answer the group may be deleted all the same.
      setDeleteError(unanswered(error) ? `${t('left.deleteUnknown')}. ${t('left.checkState')}` : problemText(error));
    }
  };

  return (
    <Page title={group.name || t('detail.title')}>
      <div className={styles.page}>
        {stale}
        {manual ? null : <Notification tone="info" title={t('detail.synced')} />}
        {isAdmin ? (
          <div className={styles.owner}>
            <p className={styles.ownerName}>
              {t('detail.owner.current', { owner: group.ownerName ?? t('detail.owner.unknownOwner') })}
            </p>
            {manual ? (
              <ChangeOwner
                group={group}
                onChanged={() => {
                  dropGroupLists(queryClient);
                  void reload();
                }}
              />
            ) : null}
          </div>
        ) : null}
        {!manual && group.description ? <p className={styles.description}>{group.description}</p> : null}

        {/* A group from Moodle has neither: its members stand alone, over the full width. */}
        {manual ? (
          <div className={styles.columns}>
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
                </div>
                {takesLong ? (
                  <Notification tone="warning" title={t('common:save.slow.title')}>
                    <p>{t('common:save.slow.text')}</p>
                  </Notification>
                ) : null}
              </form>
            </section>
            <JoinCodeSection
              group={group}
              onChanged={reload}
              asking={guard.pending !== null}
              onAtStake={setCodeAtStake}
              dropRef={dropCodeRef}
            />
          </div>
        ) : null}

        <MembersSection group={group} manual={manual} onChanged={reload} />

        <div className={styles.footer}>
          <Link className={links.quietLink} to={hrefs.groups(basePath)}>
            {t('detail.backToList')}
          </Link>
          {manual ? (
            <Button
              variant="secondary"
              onPress={() => {
                setDeleteError('');
                setDeleting(true);
              }}
            >
              {t('detail.delete.button')}
            </Button>
          ) : null}
        </div>
      </div>

      <ConflictDialog
        isOpen={conflict}
        onClose={() => setConflict(false)}
        read={() => getGroup(groupId)}
        apply={(fresh) => {
          take(fresh);
          void reload();
        }}
        texts={{
          title: t('detail.edit.conflict.title'),
          text: t('detail.edit.conflict.text'),
          note: t('detail.edit.conflict.reloadNote'),
          back: t('detail.edit.conflict.back'),
          reload: t('detail.edit.conflict.reload'),
          close: t('detail.edit.conflict.close'),
          loading: t('detail.loading'),
        }}
      />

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
              onPress={() => void removal.run(remove)}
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
        onLeave={() => {
          dropCodeRef.current?.();
          guard.leave();
        }}
        {...(sending
          ? {
              title: t('common:save.leave.title'),
              text: t('common:save.leave.text'),
              leaveLabel: t('common:save.leave.leave'),
            }
          : {})}
        {...(codeAtStake
          ? {
              title: t('detail.code.leave.title'),
              text: changed ? `${t('detail.code.leave.text')} ${t('detail.leave.text')}` : t('detail.code.leave.text'),
              closeLabel: t('detail.code.leave.close'),
              stayLabel: t('detail.code.leave.stay'),
              leaveLabel: t('detail.code.leave.leave'),
            }
          : {})}
      />
    </Page>
  );
}
