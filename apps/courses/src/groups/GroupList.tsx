import { useId, useRef, useState } from 'react';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import {
  createdItem,
  isApiError,
  nextVersion,
  sameContent,
  sendCreate,
  isServerFault,
  sendSave,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
import {
  createGroup,
  getGroup,
  updateGroup,
  useListGroups,
  type Group,
  type GroupInput,
} from '@mish/api-client/courses';
import { useFormat, useTranslation } from '@mish/i18n';
import { LeaveGuardDialog, useIsOpen, useLeaveGuard } from '@mish/ui/leave-guard';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { LazyDialog, Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { reloadGroupLists } from '../common/copies';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { unanswered } from '../common/unanswered';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import links from '../common/links.module.css';
import styles from './groups.module.css';

const PAGE_SIZE = 20;

/** `/courses/groups`: the teacher's groups (the admin sees all, Q14 B); the base of "Zpřístupnění" (V11-8, #120). */
export function GroupListPage(props: RemoteAppProps) {
  const { t } = useTranslation('groups');
  return (
    <SignedIn Page={props.Page} title={t('list.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

function Listing({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('groups');
  const format = useFormat();
  const problemText = useProblemText();
  const viewer = useViewer();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isOpen = useIsOpen();
  const [page, setPage] = useState(1);
  const groups = useListGroups({ page: page - 1, size: PAGE_SIZE }, { query: { placeholderData: keepPreviousData } });
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the groups, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(groups.data !== undefined, groups.isError && !groups.data);
  const [creating, setCreating] = useState(false);
  /** The submit button stands among the dialog's buttons, outside its form. */
  const formId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [nameError, setNameError] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  // NAV-006: what is typed into the form of a new group is not dropped without asking. Not while it is created: the
  // fields take no typing then, so nothing is there that was not sent (as the other editors).
  const unsaved = creating && !busy && (name.trim() !== '' || description.trim() !== '');
  const guard = useLeaveGuard(unsaved, navigate, busy);
  const takesLong = useTakesLong(busy);
  /** Closing the dialog asked about what is typed. */
  const [askCancel, setAskCancel] = useState(false);
  /** A create without an answer: the next submit repeats it instead of founding a second group (#646). */
  const createRef = useRef<OpenCreate<GroupInput>>(undefined);
  /** The edit after such a create, sent without an answer: the next submit may find it stored. */
  const lostRef = useRef<LostSave<Group>>(undefined);

  const refreshList = () => reloadGroupLists(queryClient);

  /** A cancelled form is over: the next one founds another group. */
  const cancel = () => {
    setAskCancel(false);
    setCreating(false);
    setName('');
    setDescription('');
    setNameError('');
    setFailure('');
    // A create without an answer may have stored the group: the list is to show it.
    if (createRef.current) void refreshList();
    createRef.current = undefined;
    lostRef.current = undefined;
  };

  /** "Zrušit", ✕, Escape or a press outside the dialog. Nothing closes it while the group is created. */
  const close = () => {
    if (busy) return;
    if (unsaved) setAskCancel(true);
    else cancel();
  };

  // Founding is for teachers (group.create; the admin has none, the API refuses anyway).
  const canCreate = viewer.isTeacher;
  const create = async () => {
    const trimmed = name.trim();
    setNameError('');
    if (!trimmed) {
      setFailure('');
      return setNameError(t('list.create.required'));
    }
    // Offline before anything is sent: nothing reaches the server, and an open create stays as it was.
    if (!navigator.onLine) return setFailure(t('left.offline'));
    setBusy(true);
    // The repeated create answered and the group was read: from here on only its edit can fail.
    let founded = false;
    try {
      const input = { name: trimmed, ...(description.trim() ? { description: description.trim() } : {}) };
      const first = await sendCreate(
        (body, key) => createGroup(body, { headers: { 'Idempotency-Key': key } }),
        input,
        createRef,
        getGroup,
      );
      let group = first.created;
      // The group was changed after it was made: this form cannot show that version, the group's page can.
      let changed = false;
      if (first.repeated) {
        const open = createRef.current;
        const found = await createdItem(createRef, () => getGroup(group.id!));
        founded = true;
        const holds = (held: Group) =>
          sameContent({ name: held.name, description: held.description || undefined }, input);
        if (holds(found)) group = found;
        else {
          // Open until the new text is stored: without its answer the next submit comes here again.
          createRef.current = open;
          const id = group.id!;
          const read = () => getGroup(id);
          try {
            const version = await nextVersion(read, first.created.version, undefined, lostRef.current);
            group = await sendSave(
              () => updateGroup(id, { ...input, description: input.description ?? null, version }),
              read,
              { version, state: undefined, holds },
              lostRef,
            );
          } catch (error) {
            if (!isApiError(error) || error.code !== 'VERSION_CONFLICT') throw error;
            changed = true;
          }
        }
      }
      createRef.current = undefined;
      lostRef.current = undefined;
      setFailure('');
      // #584: after leaving, the author stays where they are and the message names the group.
      const named = isOpen() ? null : { description: trimmed };
      // A warning stays on screen until it is closed: what was typed does not go without a word.
      showToast(
        changed
          ? {
              tone: 'warning',
              title: t('list.createChanged.title'),
              description: t('list.createChanged.text', { name: trimmed }),
            }
          : { tone: 'success', title: t('list.create.done'), ...named },
      );
      await refreshList();
      // #763: this page stays until the code of the next one has arrived; Back then finds no form that would create it again.
      cancel();
      guard.release(hrefs.group(basePath, group.id ?? ''));
    } catch (error) {
      const code = isApiError(error) ? error.code : '';
      // Deleted meanwhile: what is known of its versions is not of the next group.
      if (code === 'CREATE_STALE') lostRef.current = undefined;
      // The group exists, under the text of the create: the list is to show it.
      if (founded) void refreshList();
      if (!isOpen()) {
        const title = founded
          ? code === 'SAVE_UNKNOWN' || (code !== 'NOT_SAVED' && unanswered(error))
            ? t('left.saveUnknown')
            : t('left.notSaved')
          : unanswered(error)
            ? t('left.createUnknown')
            : t('left.notCreated');
        showToast({ tone: 'warning', title, description: trimmed });
      }
      setFailure(
        code === 'CREATE_UNKNOWN'
          ? t('list.createUnknown.text')
          : code === 'CREATE_STALE'
            ? t('list.createStale.text')
            : code === 'NOT_SAVED'
              ? t('list.editNotSaved.text')
              : code === 'SAVE_UNKNOWN'
                ? isServerFault(error)
                  ? t('common:saveServerFault')
                  : t('detail.edit.saveUnknown.text')
                : !unanswered(error)
                  ? problemText(error)
                  : founded
                    ? t('detail.edit.saveUnknown.text')
                    : t('list.createLost.text'),
      );
    } finally {
      setBusy(false);
    }
  };

  const createDialog = (
    <LazyDialog
      isOpen={creating}
      onOpenChange={(open) => !open && close()}
      title={t('list.create.title')}
      closeLabel={t('list.create.close')}
      isCloseDisabled={busy}
      actions={() => (
        <>
          <Button variant="secondary" onPress={close} isDisabled={busy}>
            {t('list.create.cancel')}
          </Button>
          <Button type="submit" form={formId} isPending={busy} pendingLabel={t('list.create.pending')}>
            {t('list.create.submit')}
          </Button>
        </>
      )}
    >
      <form
        id={formId}
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <TextField
          label={t('list.create.name')}
          value={name}
          onChange={setName}
          isRequired
          maxLength={200}
          autoFocus
          // Creating ends on the group's page: what was typed meanwhile would be lost.
          isReadOnly={busy}
          {...(nameError ? { errorMessage: nameError, isInvalid: true } : {})}
        />
        <TextField
          label={t('list.create.description')}
          value={description}
          onChange={setDescription}
          maxLength={2000}
          isReadOnly={busy}
        />
        {/* Hidden while the repeat runs, not removed: the buttons below must not move under the pointer. */}
        {failure ? (
          <p role="alert" className={busy ? `${styles.error} ${styles.unseen}` : styles.error}>
            {failure}
          </p>
        ) : null}
        {takesLong ? (
          <Notification tone="warning" title={t('common:save.slow.title')}>
            <p>{t('common:save.slow.text')}</p>
          </Notification>
        ) : null}
      </form>
    </LazyDialog>
  );

  const openCreate = canCreate ? (
    <Button onPress={() => setCreating(true)} data-tour="groups-create">
      {t('list.create.open')}
    </Button>
  ) : null;

  const total = groups.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);

  return (
    <Page title={t('list.title')} {...(openCreate ? { actions: openCreate } : {})}>
      <div className={styles.page}>
        {groups.isPending ? (
          <Skeleton label={t('list.loading')} rows={3} />
        ) : groups.isError && !groups.data ? (
          <Notification
            tone="danger"
            title={t('list.error')}
            action={
              <Button
                variant="secondary"
                id={retryFocus.retryId}
                onPress={(event) => retryFocus.arm(event.target, groups.refetch())}
              >
                {t('list.retry')}
              </Button>
            }
          >
            {problemText(groups.error)}
          </Notification>
        ) : groups.data.elements.length === 0 ? (
          <EmptyState
            title={t('list.empty.title')}
            description={t('list.empty.text')}
            {...(canCreate
              ? { action: <Button onPress={() => setCreating(true)}>{t('list.create.open')}</Button> }
              : {})}
          />
        ) : (
          <>
            <EntityList aria-label={t('list.listLabel')}>
              {groups.data.elements.map((group) => (
                <EntityRow
                  key={group.id}
                  title={<Link to={hrefs.group(basePath, group.id ?? '')}>{group.name}</Link>}
                  badges={[
                    <StatusBadge
                      key="source"
                      tone={group.source === 'moodle' ? 'info' : 'neutral'}
                      label={group.source === 'moodle' ? t('list.source.moodle') : t('list.source.manual')}
                    />,
                  ]}
                  description={group.description}
                  meta={[
                    { label: t('list.meta.members'), value: format.number(group.memberCount ?? 0) },
                    ...(viewer.isAdmin
                      ? [{ label: t('list.meta.owner'), value: group.ownerName ?? t('detail.owner.unknownOwner') }]
                      : []),
                  ]}
                />
              ))}
            </EntityList>
            <div className={styles.pager}>
              <p className={styles.range}>{t('list.range', { from, to, total })}</p>
              {pageCount > 1 ? (
                <Pagination
                  page={page}
                  pageCount={pageCount}
                  onPageChange={setPage}
                  labels={{
                    navigation: t('list.pagination.label'),
                    previous: t('list.pagination.previous'),
                    next: t('list.pagination.next'),
                    page: (n) => t('list.pagination.page', { page: n }),
                  }}
                />
              ) : null}
            </div>
          </>
        )}
        <p className={styles.back}>
          <Link className={links.quietLink} to={hrefs.list(basePath)}>
            {t('list.back')}
          </Link>
        </p>
      </div>
      {createDialog}
      <LeaveGuardDialog
        isOpen={guard.pending !== null || askCancel}
        title={t('list.leave.title')}
        text={t('list.leave.text')}
        closeLabel={t('list.leave.close')}
        stayLabel={t('list.leave.stay')}
        leaveLabel={t('list.leave.leave')}
        onStay={() => (setAskCancel(false), guard.stay())}
        onLeave={guard.pending !== null ? guard.leave : cancel}
        {...(busy
          ? {
              title: t('common:save.leave.title'),
              text: t('common:save.leave.text'),
              leaveLabel: t('common:save.leave.leave'),
            }
          : {})}
      />
    </Page>
  );
}
