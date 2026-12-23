import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { failureOutcome, isApiError } from '@mish/api-client';
import { useIdempotencyKey } from '@mish/api-client/idempotency';
import { createChapterAccessGrant, type AccessGrantInput } from '@mish/api-client/chapters';
import { useListGroups } from '@mish/api-client/courses';
import { problemMessage, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { DateField } from '@mish/ui/date-field';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { SelectDialog } from '@mish/ui/select-dialog';
import { showToast } from '@mish/ui/toast';
import { useGroupSearch } from './group-search';
import { intervalToUtc } from './interval';
import { useStudentSearch } from './student-search';
import styles from './AccessForm.module.css';

/** Groups the select holds; with more the form offers the searchable picker instead (#234). */
const GROUP_SELECT_LIMIT = 100;

type Kind = 'all' | 'group' | 'user';
const isKind = (key: unknown): key is Kind => key === 'all' || key === 'group' || key === 'user';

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
  describeError,
  groupsHref,
  removals = 0,
  onAdded,
  onUnanswered,
}: {
  id: string;
  chapterId?: string;
  /** Makes the grant; default: a grant of `chapterId`. */
  create?: (input: AccessGrantInput, options: RequestInit) => Promise<unknown>;
  /** The user's text of a refusal this form does not know (e.g. a course's grant limit); null = the generic text. */
  describeError?: (error: unknown) => string | null;
  /** "Založit skupinu" when the caller has none: the groups page of the remote chapters. */
  groupsHref: string;
  /** How many grants were removed since: the same form sent after a removal makes a new grant. */
  removals?: number;
  /** No answer: the grant may be there all the same, so the list is read again. */
  onUnanswered: () => void;
  /** The grant is made; for a student the chosen id and name, so the list can name them. */
  onAdded: (userId?: string, name?: string) => void;
}) {
  const { t, i18n } = useTranslation('access');
  // The user's text of any failure: an API problem by its code from the catalogue (KD-02), anything else the generic
  // INTERNAL_ERROR text; `detail` is never shown.
  const problemText = (error: unknown) => problemMessage(i18n, isApiError(error) ? error : { code: 'INTERNAL_ERROR' });
  const [kind, setKind] = useState<Kind | null>(null);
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
  const [busy, setBusy] = useState(false);
  // #679: one key for one create: sent again after a lost answer, the server answers with the grant it made then.
  const createKey = useIdempotencyKey();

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

  const submit = async () => {
    const next: typeof problems = {};
    if (kind === null) next.kind = t('add.kindPlaceholder');
    if (kind === 'group' && !groupId) next.group = t('add.group.required');
    if (kind === 'user' && !student) next.student = t('add.student.required');
    const interval = intervalToUtc(from, to);
    if (!interval.ok) {
      if (interval.reason === 'order') next.to = t('add.order');
      else next.from = t('add.invalid');
    }
    setProblems(next);
    setFailure(null);
    if (Object.keys(next).length > 0 || kind === null || !interval.ok) return;

    const target: AccessGrantInput['target'] =
      kind === 'all'
        ? { type: 'all-authenticated' }
        : kind === 'group'
          ? { type: 'group', groupId: groupId ?? '' }
          : { type: 'user', userId: student?.id ?? '' };
    const input: AccessGrantInput = {
      target,
      ...(interval.validFrom ? { validFrom: interval.validFrom } : {}),
      ...(interval.validTo ? { validTo: interval.validTo } : {}),
    };
    setBusy(true);
    // Offline before anything is sent: the request surely does not reach the server.
    const offline = !navigator.onLine;
    try {
      const send =
        create ?? ((body: AccessGrantInput, o: RequestInit) => createChapterAccessGrant(chapterId ?? '', body, o));
      await send(input, { headers: { 'Idempotency-Key': createKey.keyFor({ input, removals }) } });
      createKey.done();
      showToast({ tone: 'success', title: t('add.done') });
      if (kind === 'user' && student) onAdded(student.id, student.name);
      else onAdded();
    } catch (error) {
      createKey.failed(error);
      if (failureOutcome(error) === 'unanswered') {
        setFailure(offline ? t('offline') : t('add.unknown'));
        if (!offline) onUnanswered();
      } else if (isGroupNotFound(error)) {
        setProblems({ group: t('add.groupGone') });
        setGroupId(null);
        setChosenGroup(null);
        void groups.refetch();
      } else setFailure(describeError?.(error) ?? problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const items = (found.data ?? []).map((s) => ({
    id: s.id,
    label: s.name ?? s.login ?? s.id,
    ...(s.login && s.name ? { secondary: s.login } : {}),
  }));
  const tooMany = (groups.data?.total ?? 0) > (groups.data?.elements.length ?? 0);
  const groupItems = (groupSearch.data?.elements ?? []).flatMap((g) =>
    g.id ? [{ id: g.id, label: g.name ?? '' }] : [],
  );
  const groupOptions = (groups.data?.elements ?? []).flatMap((g) => (g.id ? [{ id: g.id, label: g.name ?? '' }] : []));

  return (
    <form
      id={id}
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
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
        {...(kind ? { selectedKey: kind } : { selectedKey: null })}
        onSelectionChange={(key) => {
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
              <Link className={styles.quietLink} to={groupsHref}>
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
              selectedKey={groupId}
              onSelectionChange={(key) => setGroupId(key === null ? null : String(key))}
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
          label={t('add.from')}
          value={from}
          onChange={setFrom}
          {...(problems.from ? { errorMessage: problems.from } : {})}
        />
        <DateField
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
        <Button type="submit" isPending={busy} pendingLabel={t('add.pending')}>
          {t('add.submit')}
        </Button>
      </div>
    </form>
  );
}
