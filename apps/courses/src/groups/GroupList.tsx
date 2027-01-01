import { useId, useRef, useState } from 'react';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { useTakesLong, type LostSave, type OpenCreate } from '@mish/api-client';
import { useListGroups, type Group, type GroupInput } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { filterChips, useListing } from '@mish/remote-kit/use-listing';
import { LeaveGuardDialog, useIsOpen, useLeaveGuard } from '@mish/ui/leave-guard';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, FilterSelect, SearchNotice } from '@mish/ui/filter-bar';
import { LazyDialog, Notification } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { reloadGroupLists } from '../common/copies';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { filterSchema, listParams, panelKeys, PAGE_SIZE, type GroupFilters } from './filters';
import { writeNewGroup } from './groupWrite';
import styles from './groups.module.css';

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
  const problemText = useProblemText();
  const viewer = useViewer();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isOpen = useIsOpen();
  const { filters, values, update, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: hrefs.groups(basePath),
  });
  const groups = useListGroups(listParams(values), { query: { placeholderData: keepPreviousData } });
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
    try {
      const input = { name: trimmed, ...(description.trim() ? { description: description.trim() } : {}) };
      await writeNewGroup(
        { basePath, createRef, lostRef, guard, isOpen, queryClient, t, problemText, setFailure, cancel },
        input,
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
  const filtered = filters.activeCount(['q', ...panelKeys]) > 0;
  const sourceLabel = (source: 'manual' | 'moodle') =>
    source === 'moodle' ? t('list.source.moodle') : t('list.source.manual');
  const chips = filterChips<GroupFilters>(
    [
      values.q && { id: 'q', label: t('list.filters.chip.search', { text: values.q }) },
      values.source && { id: 'source', label: t('list.filters.chip.source', { source: sourceLabel(values.source) }) },
    ],
    values,
    { update, removeLabel: (label) => t('list.filters.remove', { label }) },
  );

  return (
    <Page title={t('list.title')} {...(openCreate ? { actions: openCreate } : {})}>
      <div className={styles.page}>
        <FilterBar
          label={t('list.filters.label')}
          search={{
            label: t('list.filters.search'),
            placeholder: t('list.filters.searchPlaceholder'),
            value: values.q,
            // One request per pause in typing, not per letter (as the other listings).
            debounceMs: 300,
            onChange: (value) => update({ q: value }, true),
          }}
          panel={{
            buttonLabel: t('list.filters.panel'),
            activeCount: filters.activeCount(panelKeys),
            activeCountLabel: (count) => t('list.filters.activeCount', { count }),
            children: (
              <FilterSelect
                label={t('list.filters.source')}
                value={values.source}
                onChange={(id) => update({ source: id as GroupFilters['source'] })}
                options={[
                  { id: '', label: t('list.filters.anySource') },
                  { id: 'manual', label: sourceLabel('manual') },
                  { id: 'moodle', label: sourceLabel('moodle') },
                ]}
              />
            ),
          }}
          resultCount={groups.data ? t('list.count', { count: total }) : t('list.counting')}
          failed={groups.isError && !groups.data}
          chips={chips}
          clearAll={{ label: t('list.filters.clearAll'), onClear: () => filters.clear() }}
        />
        <SearchNotice message={searchNotice} />
        <ListingBody
          query={groups}
          page={page}
          pageSize={PAGE_SIZE}
          pageHref={pageHref}
          error={{ title: t('list.error'), retry: t('list.retry'), message: problemText }}
          loading={{ label: t('list.loading'), rows: 5, variant: 'row' }}
          pastEnd={{
            title: t('list.pastEnd.title'),
            text: t('list.pastEnd.text'),
            link: (last) => t('list.pastEnd.link', { page: last }),
          }}
          empty={
            filtered ? (
              <EmptyState
                kind="no-match"
                title={t('list.noMatch.title')}
                description={t('list.noMatch.text')}
                action={
                  <Button variant="secondary" onPress={() => filters.clear()}>
                    {t('list.filters.clearAll')}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={t('list.empty.title')}
                description={canCreate ? t('list.empty.text') : t('list.empty.textReadOnly')}
                {...(canCreate
                  ? { action: <Button onPress={() => setCreating(true)}>{t('list.create.open')}</Button> }
                  : {})}
              />
            )
          }
          range={(range) => t('list.range', range)}
          pagination={{
            navigation: t('list.pagination.label'),
            previous: t('list.pagination.previous'),
            next: t('list.pagination.next'),
            page: (n) => t('list.pagination.page', { page: n }),
          }}
        >
          <EntityList aria-label={t('list.listLabel')} busy={groups.isFetching}>
            {groups.data?.elements?.map((group) => (
              <EntityRow
                key={group.id}
                title={<Link to={hrefs.group(basePath, group.id ?? '')}>{group.name}</Link>}
                badges={[
                  <StatusBadge
                    key="source"
                    tone={group.source === 'moodle' ? 'info' : 'neutral'}
                    label={sourceLabel(group.source === 'moodle' ? 'moodle' : 'manual')}
                  />,
                ]}
                description={group.description}
                meta={[
                  { value: t('list.meta.members', { count: group.memberCount ?? 0 }) },
                  ...(viewer.isAdmin
                    ? [{ label: t('list.meta.owner'), value: group.ownerName ?? t('detail.owner.unknownOwner') }]
                    : []),
                ]}
              />
            ))}
          </EntityList>
        </ListingBody>
        <p className={styles.back}>
          <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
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
