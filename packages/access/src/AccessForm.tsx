import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { failureOutcome, madeId, isApiError, useAction } from '@mish/api-client';
import { createIdempotencyKey, type IdempotencyKey } from '@mish/api-client/idempotency';
import { createChapterAccessGrant, listChapterAccessGrants, type AccessGrantInput } from '@mish/api-client/chapters';
import { useListGroups } from '@mish/api-client/courses';
import { failureMessage, useFullSearchNote, usePartialNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { DateField } from '@mish/ui/date-field';
import { linkButtonClass } from '@mish/ui/link-button';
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

/** What the form needs of a listed grant of a chapter or a course. */
type ListedGrant = Pick<AccessGrantInput, 'target' | 'validFrom' | 'validTo'> & {
  id: string;
  creatorId?: string | null;
  /** A chapter's only: `course` = inherited from a course, never made by this form. */
  origin?: { type: string };
};

/**
 * The grant asks for the same target and days as `input`, is this form's kind (not an inherited one) and, where the
 * list says who made it, was made by this person: a course grant reaches the chapters its creator may (CRS-035).
 */
function isAsked(grant: ListedGrant, input: AccessGrantInput, userId: string | undefined): boolean {
  const time = (value?: string | null) => (value ? Date.parse(value) : null);
  const target = (t: AccessGrantInput['target']) => JSON.stringify([t.type, t.groupId ?? null, t.userId ?? null]);
  return (
    grant.origin?.type !== 'course' &&
    (!grant.creatorId || grant.creatorId === userId) &&
    target(grant.target) === target(input.target) &&
    time(grant.validFrom) === time(input.validFrom) &&
    time(grant.validTo) === time(input.validTo)
  );
}

/** #679: a create whose outcome is not known: its key, and the grants that were there before it was first sent. */
interface Open {
  key: IdempotencyKey;
  before: ReadonlySet<string> | undefined;
}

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
  const adding = useAction();
  // #679: the creates without an answer, by what they ask for: sent again (also after the form was changed and back),
  // each keeps its key, so the server answers with the grant it made then instead of making a second one.
  const [open] = useState(() => new Map<string, Open>());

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
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('offline'));
    const read = list ?? (() => listChapterAccessGrants(chapterId ?? ''));
    const send =
      create ?? ((body: AccessGrantInput, o: RequestInit) => createChapterAccessGrant(chapterId ?? '', body, o));
    const request = JSON.stringify(input);
    const held = open.get(request);
    const attempt: Open = held ?? { key: createIdempotencyKey(), before: undefined };
    const post = () => send(input, { headers: { 'Idempotency-Key': attempt.key.keyFor(input) } });
    /** `id`: the entry the server answered with. One that was there before this form sent anything was not added. */
    const added = (id?: string) => {
      open.delete(request);
      showToast(
        id && attempt.before?.has(id)
          ? { tone: 'info', title: t('add.already') }
          : { tone: 'success', title: t('add.done') },
      );
      if (kind === 'user' && student) onAdded(student.id, student.name);
      else onAdded();
    };
    const unknown = () => {
      open.set(request, attempt);
      setFailure(t('add.unknown'));
      onUnanswered();
    };
    const sendAll = async () => {
      // CRS-042: the server answers a repeat like a new grant, so only the list tells them apart; the page's one may
      // be old (another tab, another owner) or never read.
      if (!held) {
        const there = await read().catch(() => known);
        attempt.before = there && new Set(there.map((g) => g.id));
      }
      try {
        let repeated = !!held;
        // #737: a repeat without a stored answer names the grant.
        let made: { id?: string } = await post().catch((error: unknown) => {
          const id = madeId(error);
          if (!id) throw error;
          repeated = true;
          return { id };
        });
        // A key sent before is answered with the grant made then, also one that was removed since.
        if (repeated) {
          // eslint-disable-next-line mish/no-dropped-rejection -- no list is the unknown outcome below
          const now = await read().catch(() => undefined);
          if (!now) return unknown();
          if (!now.some((g) => g.id === made.id)) {
            // Removed: once more, as a new create (a new key: never a third time).
            attempt.key.done();
            made = await post();
          }
        }
        added(made.id);
      } catch (error) {
        attempt.key.failed(error);
        if (failureOutcome(error) === 'unanswered') {
          // The list decides: the grant asked for, not there before, is the one of this create.
          // eslint-disable-next-line mish/no-dropped-rejection -- without the list the outcome is said to be unknown below
          const now = await read().catch(() => undefined);
          const { before } = attempt;
          if (before && now?.some((g) => !before.has(g.id) && isAsked(g, input, userId))) added();
          else unknown();
        } else if (isGroupNotFound(error)) {
          setProblems({ group: t('add.groupGone') });
          setGroupId(null);
          setChosenGroup(null);
          void groups.refetch();
        } else setFailure(describeError?.(error) ?? problemText(error));
      }
    };
    void adding.run(sendAll);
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
        <Button type="submit" isPending={adding.pending !== null} pendingLabel={t('add.pending')}>
          {t('add.submit')}
        </Button>
      </div>
    </form>
  );
}
