// QZ-095 (#1013): the list of who has more time at a quiz and the adding, loaded when the teacher opens the section
// (BasicsSection). It is not part of the quiz's draft: each change is saved at once and makes no new version.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useListFocus, useGroupSearch, useStudentSearch } from '@mish/access';
import { isApiError, useAction } from '@mish/api-client';
import {
  deleteQuizTimeException,
  getListQuizTimeExceptionsQueryKey,
  setQuizTimeException,
  useListQuizTimeExceptions,
  type TimeAllowance,
  type TimeException,
  type TimeExceptionInput,
} from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { SelectDialog } from '@mish/ui/select-dialog';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import styles from './Editor.module.css';

const ALLOWANCES = ['x1.25', 'x1.5', 'x2', 'unlimited'] as const;
const FACTORS = { 'x1.25': 1.25, 'x1.5': 1.5, x2: 2 } as const;
const isAllowance = (key: unknown): key is TimeAllowance => ALLOWANCES.some((a) => a === key);

function useAllowanceLabel(): (allowance: TimeAllowance) => string {
  const { t } = useTranslation('quiz-time');
  return (allowance) =>
    ({
      'x1.25': t('allowance.x125'),
      'x1.5': t('allowance.x150'),
      x2: t('allowance.x200'),
      unlimited: t('allowance.unlimited'),
    })[allowance];
}

/** The texts that differ between a student and a group. */
function useKindTexts(kind: Kind) {
  const { t } = useTranslation('quiz-time');
  return kind === 'user'
    ? {
        choose: t('add.user.choose'),
        title: t('picker.user.title'),
        search: t('picker.user.search'),
        list: t('picker.user.list'),
        emptyText: t('picker.user.emptyText'),
        hint: t('picker.user.hint'),
      }
    : {
        choose: t('add.group.choose'),
        title: t('picker.group.title'),
        search: t('picker.group.search'),
        list: t('picker.group.list'),
        emptyText: t('picker.group.emptyText'),
        hint: t('picker.group.hint'),
      };
}

type Kind = 'user' | 'group';
interface Chosen {
  id: string;
  label: string;
}

const ADD_ID = 'time-exception-add';
const removeId = (id: string) => `time-exception-remove-${id}`;
const idOf = (entry: TimeException) => entry.id;

function useTargetLabel() {
  const { t } = useTranslation('quiz-time');
  return ({ target, userName, groupName, groupOwnerName }: TimeException) => {
    if (target.type === 'user')
      return userName
        ? t('target.user', { name: userName })
        : t('target.userUnknown', { tail: (target.userId ?? '').slice(-6) });
    if (!groupName) return t('target.groupGone');
    return groupOwnerName
      ? t('target.groupOwned', { name: groupName, owner: groupOwnerName })
      : t('target.group', { name: groupName });
  };
}

/** The picker of a student (by name or login, as for a chapter) or of a group. */
function Picker({ kind, onPick, onClose }: { kind: Kind; onPick: (chosen: Chosen) => void; onClose: () => void }) {
  const { t } = useTranslation('quiz-time');
  const problemText = useProblemText('quiz-editor');
  const texts = useKindTexts(kind);
  const [query, setQuery] = useState('');
  const students = useStudentSearch(query, kind === 'user');
  const groups = useGroupSearch(query, kind === 'group');
  const search = kind === 'user' ? students : groups;
  const short = kind === 'user' && !students.searchable;
  const items: Chosen[] =
    kind === 'user'
      ? (short ? [] : (students.data ?? [])).map((s) => ({ id: s.id, label: s.name ?? s.login ?? s.id }))
      : (groups.data?.elements ?? []).flatMap((g) =>
          g.id
            ? [
                {
                  id: g.id,
                  label: g.ownerName ? t('picker.ownedBy', { name: g.name ?? '', owner: g.ownerName }) : (g.name ?? ''),
                },
              ]
            : [],
        );
  return (
    <SelectDialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={texts.title}
      closeLabel={t('picker.close')}
      searchLabel={texts.search}
      items={items}
      // The dialog remembers the pick through a new search: one no longer shown cannot be confirmed.
      canSelect={(id) => items.some((item) => item.id === id)}
      onSelect={(id) => {
        const chosen = items.find((item) => item.id === id);
        if (chosen) onPick(chosen);
        onClose();
      }}
      onSearchChange={setQuery}
      cancelLabel={t('picker.cancel')}
      confirmLabel={t('picker.pick')}
      listLabel={texts.list}
      resultCount={(count) => t('picker.count', { count })}
      empty={
        short
          ? { title: t('picker.short.title'), description: t('picker.short.text') }
          : search.isError
            ? { title: t('picker.error'), description: problemText(search.error) }
            : { title: t('picker.empty'), description: texts.emptyText }
      }
      hint={texts.hint}
    />
  );
}

/** The server's refusals of a choice, said for what they are: the section marks no field. */
function useRefusalText(): (failed: unknown) => string {
  const { t } = useTranslation('quiz-time');
  const problemText = useProblemText('quiz-editor');
  return (failed) => {
    const texts: Record<string, string> = {
      QUIZ_WITHOUT_TIME_LIMIT: t('add.noLimit'),
      STUDENT_NOT_FOUND: t('add.studentGone'),
      GROUP_NOT_FOUND: t('add.groupGone'),
      TIME_EXCEPTION_LIMIT: t('add.full'),
    };
    const code = isApiError(failed) ? failed.errors?.[0]?.code : undefined;
    return (code && texts[code]) || problemText(failed);
  };
}

/** A failed add: what to say, and what to send again where that can help. */
interface Failure {
  text: string;
  again?: { input: TimeExceptionInput; name: string } | undefined;
}

/** Whom and how much; the choice in the picker saves it, so nothing chosen waits to be lost. */
function AddForm({
  quizId,
  onSaved,
  failure,
  onFailure,
}: {
  quizId: string;
  onSaved: () => Promise<void>;
  failure: Failure | undefined;
  onFailure: (failure: Failure | undefined) => void;
}) {
  const { t } = useTranslation('quiz-time');
  const [kind, setKind] = useState<Kind>('user');
  const [allowance, setAllowance] = useState<TimeAllowance>('x1.5');
  const [picking, setPicking] = useState(false);
  const adding = useAction();
  const texts = useKindTexts(kind);
  const allowanceLabel = useAllowanceLabel();
  const refusalText = useRefusalText();

  // The dialog gives the focus back by itself only to a button that had it, which a mouse press need not give.
  const close = () => {
    setPicking(false);
    requestAnimationFrame(() => document.getElementById(ADD_ID)?.focus());
  };

  const send = (input: TimeExceptionInput, name: string) => {
    onFailure(undefined);
    void adding.run(async () => {
      try {
        await setQuizTimeException(quizId, input);
        showToast({ tone: 'success', title: t('add.done') });
      } catch (failed) {
        // A refusal of the choice would come again; anything else may pass on the next press.
        const refused = isApiError(failed) && !!failed.errors?.length;
        onFailure({ text: refusalText(failed), again: refused ? undefined : { input, name } });
      }
      await onSaved();
    });
  };

  const add = ({ id, label }: Chosen) =>
    send({ target: kind === 'user' ? { type: kind, userId: id } : { type: kind, groupId: id }, allowance }, label);

  const sendAgain = ({ input, name }: NonNullable<Failure['again']>) => {
    // The pressed button goes with the error: the keyboard waits on the one that stays.
    document.getElementById(ADD_ID)?.focus();
    send(input, name);
  };

  return (
    <>
      <div className={styles.grid2}>
        <Select
          label={t('add.kind')}
          placeholder={t('add.kind')}
          options={[
            { id: 'user', label: t('add.user.kind') },
            { id: 'group', label: t('add.group.kind') },
          ]}
          value={kind}
          onChange={(key) => {
            setKind(key === 'group' ? 'group' : 'user');
            onFailure(undefined);
          }}
        />
        <Select
          label={t('add.allowance')}
          placeholder={t('add.allowance')}
          options={ALLOWANCES.map((id) => ({ id, label: allowanceLabel(id) }))}
          value={allowance}
          onChange={(key) => isAllowance(key) && setAllowance(key)}
        />
      </div>
      <div className={styles.exceptionActions}>
        <Button
          id={ADD_ID}
          variant="secondary"
          isPending={adding.pending !== null}
          pendingLabel={t('add.pending')}
          onPress={() => setPicking(true)}
        >
          {texts.choose}
        </Button>
      </div>
      {failure ? (
        <p role="alert" className={styles.exceptionError}>
          {failure.text}
        </p>
      ) : null}
      {failure?.again ? (
        <div className={styles.exceptionActions}>
          <Button variant="secondary" onPress={() => sendAgain(failure.again!)}>
            {t('add.again', { name: failure.again.name, allowance: allowanceLabel(failure.again.input.allowance) })}
          </Button>
        </div>
      ) : null}
      {picking ? <Picker kind={kind} onPick={add} onClose={close} /> : null}
    </>
  );
}

export default function TimeExceptions({ quizId, limit }: { quizId: string; limit: number }) {
  const { t } = useTranslation('quiz-time');
  const problemText = useProblemText('quiz-editor');
  const targetLabel = useTargetLabel();
  const allowanceLabel = useAllowanceLabel();
  // The limit an attempt gets with it, as the server counts it: a started minute counts.
  const minutesText = (allowance: TimeAllowance) =>
    limit > 0 && allowance !== 'unlimited'
      ? ` ${t('minutes', { minutes: Math.ceil(limit * FACTORS[allowance]) })}`
      : '';
  const queryClient = useQueryClient();
  const list = useListQuizTimeExceptions(quizId, { query: { refetchOnMount: 'always' } });
  const removing = useAction<string>();
  const [error, setError] = useState('');
  const [addFailure, setAddFailure] = useState<Failure>();
  const entries = list.data?.elements;
  const markRemoved = useListFocus(entries, { idOf, buttonId: removeId, fallbackId: ADD_ID, failed: list.isError });
  const reload = () => queryClient.invalidateQueries({ queryKey: getListQuizTimeExceptionsQueryKey(quizId) });

  const remove = (id: string, at: number) =>
    void removing.run(async () => {
      setError('');
      try {
        await deleteQuizTimeException(quizId, id);
      } catch (failed) {
        // Removed already, also by a press whose answer was lost: the list says it.
        if (!isApiError(failed) || failed.status !== 404) return setError(problemText(failed));
      }
      setAddFailure(undefined);
      markRemoved({ id, at });
      showToast({ tone: 'success', title: t('remove.done') });
      await reload();
    }, id);

  return (
    <>
      {limit > 0 || entries?.length ? <p className={styles.hint}>{limit > 0 ? t('intro') : t('waiting')}</p> : null}
      {list.isPending ? (
        <Skeleton label={t('loading')} rows={2} />
      ) : !entries ? (
        <Notification
          tone="warning"
          title={t('error')}
          action={
            <Button variant="secondary" onPress={() => void list.refetch()}>
              {t('retry')}
            </Button>
          }
        >
          {problemText(list.error)}
        </Notification>
      ) : entries.length === 0 ? (
        <p className={styles.hint}>{t('empty')}</p>
      ) : (
        <ul className={styles.rows} aria-label={t('list')}>
          {entries.map((entry, at) => (
            <li key={entry.id} className={styles.exceptionRow}>
              <span>
                {targetLabel(entry)} · {allowanceLabel(entry.allowance)}
                {minutesText(entry.allowance)}
              </span>
              <Button
                id={removeId(entry.id)}
                variant="quiet"
                aria-label={t('remove.label', { target: targetLabel(entry) })}
                isPending={removing.pending === entry.id}
                pendingLabel={t('remove.pending')}
                onPress={() => remove(entry.id, at)}
              >
                {t('remove.button')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className={styles.exceptionError}>
          {error}
        </p>
      ) : null}
      {limit > 0 ? <AddForm quizId={quizId} onSaved={reload} failure={addFailure} onFailure={setAddFailure} /> : null}
    </>
  );
}
