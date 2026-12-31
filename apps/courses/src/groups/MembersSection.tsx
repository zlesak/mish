import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, useAction } from '@mish/api-client';
import {
  addGroupMembers,
  getGetGroupQueryKey,
  getGroup,
  removeGroupMember,
  type Group,
} from '@mish/api-client/courses';
import type { StudentSummary } from '@mish/api-client/users';
import { useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, LazyDialog } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { unanswered } from '../common/unanswered';
import { useStudentSearch } from '@mish/access';
import styles from './groups.module.css';

type Member = NonNullable<Group['members']>[number];

const SEARCH_ID = 'group-members-search';
const removeId = (memberId: string) => `group-member-remove-${memberId}`;
const addId = (studentId: string) => `group-member-add-${studentId}`;

/**
 * Members of a group and "Přidat studenty": a teacher adds known students found by name or login (≥ 3 characters,
 * R61), never browses everyone; whoever has not signed in yet joins by code. The server checks the group, the
 * students and the 2000 limit (GROUP_FULL); this section shows its answers.
 */
export function MembersSection({
  group,
  manual,
  onChanged,
}: {
  group: Group;
  manual: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('groups');
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const groupId = group.id ?? '';
  const members = group.members ?? [];
  const memberIds = new Set(members.map((m) => m.id));
  const [query, setQuery] = useState('');
  const found = useStudentSearch(query, manual);
  const [failure, setFailure] = useState('');
  /** By the student's id: another one may be added meanwhile. */
  const adding = useAction<string>();
  const [removing, setRemoving] = useState<Member | null>(null);
  const [removeError, setRemoveError] = useState('');
  const removal = useAction();
  // #437 (as the course's OwnersSection): the removed row takes the "Odebrat" the dialog would return focus to, so the
  // keyboard moves to the member now in its place (or the one above), or to the student search when nobody is left.
  // React Aria's own return (a frame after the dialog closes) only acts on <body>, so it does not fight this.
  const removedRef = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    const removed = removedRef.current;
    const rows = group.members ?? [];
    if (!removed || rows.some((m) => m.id === removed.id)) return;
    removedRef.current = null;
    const neighbour = rows[Math.min(removed.at, rows.length - 1)];
    (neighbour ? document.getElementById(removeId(neighbour.id)) : document.getElementById(SEARCH_ID))?.focus();
  }, [group.members]);
  // #441: an added student's "Přidat" turns into "Už je členem", so the keyboard moves on to the next result that can
  // still be added (adding several students of one search is then one Enter each), wrapping to the first one when only
  // earlier results are left, or to the search field when nobody can be added (a new search). Members in between are
  // skipped. If the results changed meanwhile and no longer hold the added student, "next" is the first addable one.
  // Only while the focus is lost: a user who has moved on keeps it.
  const addedRef = useRef<string | null>(null);
  const results = found.data;
  useEffect(() => {
    const added = addedRef.current;
    const rows = group.members ?? [];
    if (!added || !rows.some((m) => m.id === added)) return;
    addedRef.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const list = results ?? [];
    const addable = (s: StudentSummary) => !rows.some((m) => m.id === s.id);
    const next = list.slice(list.findIndex((s) => s.id === added) + 1).find(addable) ?? list.find(addable);
    ((next && document.getElementById(addId(next.id))) || document.getElementById(SEARCH_ID))?.focus();
  }, [group.members, results]);

  const nameOf = (m: { name?: string | null; login?: string | null }) => m.name ?? t('detail.members.unnamed');

  const add = async (student: StudentSummary) => {
    setFailure('');
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure(t('left.offline'));
    const added = () => showToast({ tone: 'success', title: t('detail.add.done') });
    const send = async () => {
      try {
        await addGroupMembers(groupId, { userIds: [student.id] });
        addedRef.current = student.id;
        added();
        await onChanged();
      } catch (error) {
        if (unanswered(error)) {
          // #679: the group is read again; with the student in it, the add is done.
          // eslint-disable-next-line mish/no-dropped-rejection -- without the group the outcome is handled below
          const found = await getGroup(groupId).catch(() => undefined);
          addedRef.current = student.id;
          if (found) queryClient.setQueryData(getGetGroupQueryKey(groupId), found);
          else void onChanged();
          if (found?.members?.some((m) => m.id === student.id)) return added();
          return setFailure(`${t('detail.add.unknownResult')}. ${t('left.retrySafe')}`);
        }
        // A student who is not (any more) a known user is a field error of VALIDATION_FAILED (R61): say it plainly.
        const unknown = isApiError(error) && !!error.errors?.some((e) => e.code === 'USER_UNKNOWN');
        setFailure(unknown ? t('detail.add.unknown') : problemText(error));
      }
    };
    void adding.run(send, student.id);
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveError('');
    if (!navigator.onLine) return setRemoveError(t('left.offline'));
    const removed = async () => {
      removedRef.current = { id: removing.id, at: members.findIndex((m) => m.id === removing.id) };
      showToast({ tone: 'success', title: t('detail.members.removed') });
      setRemoving(null);
      await onChanged();
    };
    const send = async () => {
      try {
        await removeGroupMember(groupId, removing.id);
        await removed();
      } catch (error) {
        if (!unanswered(error)) return setRemoveError(problemText(error));
        // #679: the group is read again; without the member in it, they were removed.
        // eslint-disable-next-line mish/no-dropped-rejection -- without the group the outcome is said to be unknown below
        const found = await getGroup(groupId).catch(() => undefined);
        if (found) queryClient.setQueryData(getGetGroupQueryKey(groupId), found);
        if (found && !found.members?.some((m) => m.id === removing.id)) return await removed();
        setRemoveError(`${t('detail.members.removeUnknown')}. ${t('left.checkState')}`);
        if (!found) void onChanged();
      }
    };
    void removal.run(send);
  };

  return (
    <section className={styles.card} aria-labelledby="group-members">
      <h2 id="group-members" className={styles.cardTitle}>
        {t('detail.members.title')}
      </h2>
      {/* A group from Moodle without members says it once, below. */}
      {manual || members.length > 0 ? (
        <p className={styles.muted}>{t('detail.members.count', { count: group.memberCount ?? members.length })}</p>
      ) : null}
      {manual ? (
        <div className={styles.adding}>
          <h3 className={styles.title}>{t('detail.add.title')}</h3>
          <TextField
            id={SEARCH_ID}
            type="search"
            label={t('detail.add.label')}
            description={t('detail.add.help')}
            value={query}
            onChange={setQuery}
          />
          <div role="status">
            {!found.searchable
              ? query.trim()
                ? t('detail.add.short')
                : ''
              : found.isFetching
                ? t('detail.add.searching')
                : found.isError
                  ? ''
                  : t('detail.add.count', { count: found.data?.length ?? 0 })}
          </div>
          {found.searchable && found.isError ? (
            <Notification tone="danger" title={t('detail.add.error')}>
              {problemText(found.error)}
            </Notification>
          ) : null}
          {found.searchable && !found.isError && !found.isFetching && found.data?.length === 0 ? (
            <p className={styles.muted}>{t('detail.add.none')}</p>
          ) : null}
          {found.searchable && fullNote(found.data) ? <p className={styles.muted}>{fullNote(found.data)}</p> : null}
          {found.searchable && found.data && found.data.length > 0 ? (
            <ul className={styles.rows} aria-label={t('detail.add.results')}>
              {found.data.map((student) => (
                <li key={student.id} className={styles.row}>
                  <div className={styles.main}>
                    <p className={styles.name}>{nameOf(student)}</p>
                    {student.login ? (
                      <p className={`${styles.meta} ${styles.login}`}>
                        {t('detail.members.login', { login: student.login })}
                      </p>
                    ) : null}
                  </div>
                  {memberIds.has(student.id) ? (
                    <span className={styles.muted}>{t('detail.add.already')}</span>
                  ) : (
                    <Button
                      id={addId(student.id)}
                      isPending={adding.pending === student.id}
                      pendingLabel={t('detail.add.pending')}
                      aria-label={t('detail.add.addLabel', { name: nameOf(student) })}
                      onPress={() => void add(student)}
                    >
                      {t('detail.add.add')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {failure ? (
            <p role="alert" className={styles.error}>
              {failure}
            </p>
          ) : null}
        </div>
      ) : null}

      {members.length === 0 ? (
        <p>{manual ? t('detail.members.empty') : t('detail.members.emptySynced')}</p>
      ) : (
        <ul className={`${styles.rows} ${styles.members}`} aria-label={t('detail.members.list')}>
          {members.map((member) => (
            <li key={member.id} className={styles.row}>
              <div className={styles.main}>
                <p className={styles.name}>{nameOf(member)}</p>
                {member.login ? (
                  <p className={`${styles.meta} ${styles.login}`}>
                    {t('detail.members.login', { login: member.login })}
                  </p>
                ) : null}
              </div>
              {manual ? (
                <Button
                  id={removeId(member.id)}
                  variant="quiet"
                  aria-label={t('detail.members.removeLabel', { name: nameOf(member) })}
                  onPress={() => {
                    setRemoveError('');
                    setRemoving(member);
                  }}
                >
                  {t('detail.members.remove')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <LazyDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        role="alertdialog"
        title={t('detail.members.removeTitle')}
        closeLabel={t('detail.members.removeClose')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setRemoving(null)}>
              {t('detail.members.removeCancel')}
            </Button>
            <Button
              isPending={removal.pending !== null}
              pendingLabel={t('detail.members.removePending')}
              onPress={() => void confirmRemove()}
            >
              {t('detail.members.removeConfirm')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.members.removeText', { name: removing ? nameOf(removing) : '' })}</p>
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
