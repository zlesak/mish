import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { isApiError, useAction } from '@mish/api-client';
import { createChapterAccessGrant, listChapterAccessGrants, type AccessGrantInput } from '@mish/api-client/chapters';
import { useListGroups } from '@mish/api-client/courses';
import { failureMessage, useFullSearchNote, usePartialNote, useTranslation } from '@mish/i18n';
import { Button, linkButtonClass } from '@mish/ui/button';
import { DateField } from '@mish/ui/date-field';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { SelectDialog } from '@mish/ui/select-dialog';
import { showToast } from '@mish/ui/toast';
import { createGrant, grantInput, type GrantKind, type ListedGrant, type OpenGrant } from './grant';
import { useGroupSearch } from './group-search';
import { useStudentSearch } from './student-search';
import { unfinishedDates } from './unfinished-dates';
import styles from './AccessForm.module.css';

/** Groups the select holds; with more the form offers the searchable picker instead (#234). */
const GROUP_SELECT_LIMIT = 100;

const isKind = (key: unknown): key is GrantKind => key === 'all' || key === 'group' || key === 'user';

const isGroupNotFound = (error: unknown) =>
  isApiError(error) && error.status === 422 && !!error.errors?.some((e) => e.code === 'GROUP_NOT_FOUND');

/**
 * The form of "Přidat zpřístupnění": all signed-in users, a group of the teacher (the groups the API lists for them)
 * or one student found by name or login, with optional days from and until. The server validates everything again.
 * Loaded when the form is first opened (selects, picker and date fields stay out of the reader's first load).
 * A chapter's grant by default; a course passes its own `create` (createCourseAccessGrant, PV-4). One form for the
 * remotes chapters and courses (#381: @mish/access/form, each remote bundles it as a lazy chunk).
 */
export default function AccessForm({
  id,
  chapterId,
  create,
  list,
  known,
  userId,
  describeError,
  groupsHref,
  onAdded,
  onUnanswered,
}: {
  id: string;
  chapterId?: string;
  /** Makes the grant; default: a grant of `chapterId`. */
  create?: (input: AccessGrantInput, options: RequestInit) => Promise<{ id: string }>;
  /** The user's text of a refusal this form does not know (e.g. a course's grant limit); null = the generic text. */
  describeError?: (error: unknown) => string | null;
  /** "Založit skupinu" when the caller has none: the groups page of the remote chapters. */
  groupsHref: string;
  /** Reads the grants anew; default: those of `chapterId`. */
  list?: () => Promise<readonly ListedGrant[]>;
  /** The grants the page shows now (undefined: not read); stands in when the read before a create fails. */
  known: readonly ListedGrant[] | undefined;
  /** The signed-in user. */
  userId: string | undefined;
  /** No answer: the grant may be there all the same, so the list is read again. */
  onUnanswered: () => void;
  /** The grant is made; for a student the chosen id and name, so the list can name them. */
  onAdded: (userId?: string, name?: string) => void;
}) {
  const { t, i18n } = useTranslation('access');
  const partialNote = usePartialNote();
  const fullNote = useFullSearchNote();
  // The user's text of any failure, from the catalogue; `detail` is never shown.
  const problemText = (error: unknown) => failureMessage(i18n, error);
  const [kind, setKind] = useState<GrantKind | null>(null);
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [problems, setProblems] = useState<{
    kind?: string;
    group?: string;
    student?: string;
    to?: string;
    from?: string;
  }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const adding = useAction();
  // #679: the creates without an answer, by what they ask for: sent again (also after the form was changed and back),
  // each keeps its key, so the server answers with the grant it made then instead of making a second one.
  const [open] = useState(() => new Map<string, OpenGrant>());

  const groups = useListGroups({ size: GROUP_SELECT_LIMIT }, { query: { enabled: kind === 'group' } });
  // #443: after a pressed "Zkusit znovu" that brought the groups, the keyboard goes to the control they restored – the
  // select of the groups, "Vybrat skupinu" of the picker (over 100), or "Založit skupinu" when there are none – the
  // first one in the group's part of the form; one that failed again: to the new button. Not to <body>.
  const groupRef = useRef<HTMLDivElement>(null);
  const groupRetry = useRetryFocus(groups.isSuccess, groups.isError, () =>
    groupRef.current?.querySelector<HTMLElement>('button, a[href]'),
  );
  // #234: more groups than the select holds (an admin sees all): a picker that searches by name on the server.
  const [pickingGroup, setPickingGroup] = useState(false);
  const [groupQuery, setGroupQuery] = useState('');
  const [chosenGroup, setChosenGroup] = useState<string | null>(null);
  const groupSearch = useGroupSearch(groupQuery, pickingGroup);
  const found = useStudentSearch(query, picking);

  const submit = () => {
    const checked = grantInput({ kind, groupId, studentId: student?.id, from, to });
    const wrong = 'problems' in checked ? checked.problems : {};
    const half = unfinishedDates([`${id}-from`, `${id}-to`]);
    const unfinished = (field: string) =>
      half.some((f) => f.id === `${id}-${field}`) ? t('common:date.unfinished') : '';
    setProblems({
      ...(wrong.kind ? { kind: t('add.kindPlaceholder') } : {}),
      ...(wrong.group ? { group: t('add.group.required') } : {}),
      ...(wrong.student ? { student: t('add.student.required') } : {}),
      ...(wrong.to ? { to: t('add.order') } : {}),
      ...(wrong.from ? { from: t('add.invalid') } : {}),
      ...(unfinished('from') ? { from: unfinished('from') } : {}),
      ...(unfinished('to') ? { to: unfinished('to') } : {}),
    });
    setFailure(null);
    if ('problems' in checked || half.length > 0) return half[0]?.focus();
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('offline'));
    const read = list ?? (() => listChapterAccessGrants(chapterId ?? ''));
    const send =
      create ?? ((body: AccessGrantInput, o: RequestInit) => createChapterAccessGrant(chapterId ?? '', body, o));
    const sendAll = async () => {
      const made = await createGrant({ input: checked.input, open, send, read, known, userId });
      if (made.result === 'added') {
        showToast(made.already ? { tone: 'info', title: t('add.already') } : { tone: 'success', title: t('add.done') });
        if (kind === 'user' && student) onAdded(student.id, student.name);
        else onAdded();
      } else if (made.result === 'unknown') {
        setFailure(t('add.unknown'));
        onUnanswered();
      } else if (isGroupNotFound(made.error)) {
        setProblems({ group: t('add.groupGone') });
        setGroupId(null);
        setChosenGroup(null);
        void groups.refetch();
      } else setFailure(describeError?.(made.error) ?? problemText(made.error));
    };
    void adding.run(sendAll);
  };

  const items = (found.data ?? []).map((s) => ({
    id: s.id,
    label: s.name ?? s.login ?? s.id,
    ...(s.login && s.name ? { secondary: s.login } : {}),
  }));
  const tooMany = (groups.data?.total ?? 0) > (groups.data?.elements.length ?? 0);
  // An admin is listed every group with its owner's name (CRS-043); a teacher only her own, without one.
  const groupLabel = (g: { name?: string | null | undefined; ownerName?: string | null | undefined }) =>
    g.ownerName ? t('add.group.ownedBy', { name: g.name ?? '', owner: g.ownerName }) : (g.name ?? '');
  const groupItems = (groupSearch.data?.elements ?? []).flatMap((g) =>
    g.id ? [{ id: g.id, label: groupLabel(g) }] : [],
  );
  const groupOptions = (groups.data?.elements ?? []).flatMap((g) => (g.id ? [{ id: g.id, label: groupLabel(g) }] : []));

  return (
    <form
      id={id}
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h3 className={styles.formTitle}>{t('add.title')}</h3>
      <Select
        label={t('add.kind')}
        placeholder={t('add.kindPlaceholder')}
        isRequired
        options={[
          { id: 'all', label: t('add.kinds.all') },
          { id: 'group', label: t('add.kinds.group') },
          { id: 'user', label: t('add.kinds.user') },
        ]}
        value={kind}
        onChange={(key) => {
          if (isKind(key)) setKind(key);
          setProblems({});
        }}
        {...(problems.kind ? { errorMessage: problems.kind, isInvalid: true } : {})}
      />

      {kind === 'group' ? (
        <div ref={groupRef}>
          {groups.isPending ? (
            <p role="status">{t('add.group.loading')}</p>
          ) : groups.isError ? (
            <Notification
              tone="danger"
              title={t('add.group.error')}
              action={
                <Button
                  variant="secondary"
                  id={groupRetry.retryId}
                  onPress={(event) => groupRetry.arm(event.target, groups.refetch())}
                >
                  {t('retry')}
                </Button>
              }
            >
              {problemText(groups.error)}
            </Notification>
          ) : groupOptions.length === 0 ? (
            <p>
              {t('add.group.empty')}{' '}
              <Link className={linkButtonClass('secondary')} to={groupsHref}>
                {t('add.group.create')}
              </Link>
            </p>
          ) : tooMany ? (
            <div>
              <div className={styles.student}>
                <Button
                  variant="secondary"
                  onPress={() => {
                    setGroupQuery('');
                    setPickingGroup(true);
                  }}
                >
                  {chosenGroup ? t('add.group.change') : t('add.group.button')}
                </Button>
                <p>{chosenGroup ? t('add.group.chosen', { name: chosenGroup }) : t('add.group.none')}</p>
              </div>
              {problems.group ? (
                <p role="alert" className={styles.error}>
                  {problems.group}
                </p>
              ) : null}
              {pickingGroup ? (
                <SelectDialog
                  isOpen
                  onOpenChange={(open) => !open && setPickingGroup(false)}
                  title={t('groupPicker.title')}
                  closeLabel={t('picker.close')}
                  searchLabel={t('groupPicker.search')}
                  items={groupItems}
                  onSelect={(id) => {
                    const chosen = groupItems.find((g) => g.id === id);
                    if (chosen) {
                      setGroupId(chosen.id);
                      setChosenGroup(chosen.label);
                    }
                    setProblems({});
                    setPickingGroup(false);
                  }}
                  onSearchChange={setGroupQuery}
                  cancelLabel={t('picker.cancel')}
                  confirmLabel={t('picker.pick')}
                  listLabel={t('groupPicker.list')}
                  resultCount={(count) => t('groupPicker.count', { count })}
                  note={partialNote('groups', groupSearch.data)}
                  empty={
                    groupSearch.isError
                      ? { title: t('groupPicker.error'), description: problemText(groupSearch.error) }
                      : { title: t('groupPicker.empty.title'), description: t('groupPicker.empty.text') }
                  }
                  hint={t('groupPicker.hint')}
                />
              ) : null}
            </div>
          ) : (
            <Select
              label={t('add.group.label')}
              placeholder={t('add.group.placeholder')}
              isRequired
              options={groupOptions}
              value={groupId}
              onChange={(key) => setGroupId(key === null ? null : String(key))}
              {...(problems.group ? { errorMessage: problems.group, isInvalid: true } : {})}
            />
          )}
        </div>
      ) : null}

      {kind === 'user' ? (
        <div>
          <div className={styles.student}>
            <Button
              variant="secondary"
              onPress={() => {
                setQuery('');
                setPicking(true);
              }}
            >
              {student ? t('add.student.change') : t('add.student.button')}
            </Button>
            <p>{student ? t('add.student.chosen', { name: student.name }) : t('add.student.none')}</p>
          </div>
          {problems.student ? (
            <p role="alert" className={styles.error}>
              {problems.student}
            </p>
          ) : null}
          {picking ? (
            <SelectDialog
              isOpen
              onOpenChange={(open) => !open && setPicking(false)}
              title={t('picker.title')}
              closeLabel={t('picker.close')}
              searchLabel={t('picker.search')}
              items={found.searchable ? items : []}
              onSelect={(studentId) => {
                const chosen = found.data?.find((s) => s.id === studentId);
                if (chosen) setStudent({ id: chosen.id, name: chosen.name ?? chosen.login ?? chosen.id });
                setProblems({});
                setPicking(false);
              }}
              onSearchChange={setQuery}
              cancelLabel={t('picker.cancel')}
              confirmLabel={t('picker.pick')}
              listLabel={t('picker.list')}
              resultCount={(count) => t('picker.count', { count })}
              note={found.searchable ? fullNote(found.data) : undefined}
              empty={
                !found.searchable
                  ? { title: t('picker.short.title'), description: t('picker.short.text') }
                  : found.isError
                    ? { title: t('picker.error'), description: problemText(found.error) }
                    : { title: t('picker.empty.title'), description: t('picker.empty.text') }
              }
              hint={t('picker.hint')}
            />
          ) : null}
        </div>
      ) : null}

      <div className={styles.dates}>
        <DateField
          id={`${id}-from`}
          label={t('add.from')}
          value={from}
          onChange={setFrom}
          {...(problems.from ? { errorMessage: problems.from } : {})}
        />
        <DateField
          id={`${id}-to`}
          label={t('add.to')}
          value={to}
          onChange={setTo}
          description={t('add.intervalHelp')}
          {...(problems.to ? { errorMessage: problems.to } : {})}
        />
      </div>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
      <div>
        <Button type="submit" isPending={adding.pending !== null} pendingLabel={t('add.pending')}>
          {t('add.submit')}
        </Button>
      </div>
    </form>
  );
}
