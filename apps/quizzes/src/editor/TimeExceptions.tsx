// QZ-095 (#1013): more time at this quiz for a student or a group, under the basics of a stored quiz with a time limit.
// It is not part of the quiz's draft: each change is saved at once and makes no new version of the quiz.
import { useId, useState } from 'react';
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
const isAllowance = (key: unknown): key is TimeAllowance => ALLOWANCES.some((a) => a === key);

function useAllowanceLabel(): (allowance: TimeAllowance) => string {
  const { t } = useTranslation('quiz-editor');
  return (allowance) =>
    ({
      'x1.25': t('moreTime.allowance.x125'),
      'x1.5': t('moreTime.allowance.x150'),
      x2: t('moreTime.allowance.x200'),
      unlimited: t('moreTime.allowance.unlimited'),
    })[allowance];
}

/** The texts that differ between a student and a group. */
function useKindTexts(kind: Kind) {
  const { t } = useTranslation('quiz-editor');
  return kind === 'user'
    ? {
        choose: t('moreTime.add.user.choose'),
        none: t('moreTime.add.user.none'),
        required: t('moreTime.add.user.required'),
        title: t('moreTime.picker.user.title'),
        search: t('moreTime.picker.user.search'),
        list: t('moreTime.picker.user.list'),
        emptyText: t('moreTime.picker.user.emptyText'),
        hint: t('moreTime.picker.user.hint'),
      }
    : {
        choose: t('moreTime.add.group.choose'),
        none: t('moreTime.add.group.none'),
        required: t('moreTime.add.group.required'),
        title: t('moreTime.picker.group.title'),
        search: t('moreTime.picker.group.search'),
        list: t('moreTime.picker.group.list'),
        emptyText: t('moreTime.picker.group.emptyText'),
        hint: t('moreTime.picker.group.hint'),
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
  const { t } = useTranslation('quiz-editor');
  return ({ target, userName, groupName, groupOwnerName }: TimeException) => {
    if (target.type === 'user')
      return userName
        ? t('moreTime.target.user', { name: userName })
        : t('moreTime.target.userUnknown', { tail: (target.userId ?? '').slice(-6) });
    if (!groupName) return t('moreTime.target.groupGone');
    return groupOwnerName
      ? t('moreTime.target.groupOwned', { name: groupName, owner: groupOwnerName })
      : t('moreTime.target.group', { name: groupName });
  };
}

/** The picker of a student (by name or login, as for a chapter) or of a group. */
function Picker({ kind, onPick, onClose }: { kind: Kind; onPick: (chosen: Chosen) => void; onClose: () => void }) {
  const { t } = useTranslation('quiz-editor');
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
                  label: g.ownerName
                    ? t('moreTime.picker.ownedBy', { name: g.name ?? '', owner: g.ownerName })
                    : (g.name ?? ''),
                },
              ]
            : [],
        );
  return (
    <SelectDialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={texts.title}
      closeLabel={t('moreTime.picker.close')}
      searchLabel={texts.search}
      items={items}
      onSelect={(id) => {
        const chosen = items.find((item) => item.id === id);
        if (chosen) onPick(chosen);
        onClose();
      }}
      onSearchChange={setQuery}
      cancelLabel={t('moreTime.picker.cancel')}
      confirmLabel={t('moreTime.picker.pick')}
      listLabel={texts.list}
      resultCount={(count) => t('moreTime.picker.count', { count })}
      empty={
        short
          ? { title: t('moreTime.picker.short.title'), description: t('moreTime.picker.short.text') }
          : search.isError
            ? { title: t('moreTime.picker.error'), description: problemText(search.error) }
            : { title: t('moreTime.picker.empty'), description: texts.emptyText }
      }
      hint={texts.hint}
    />
  );
}

/** Whom, how much, "Přidat". Setting a person or a group that has more time already changes it. */
function AddForm({ quizId, onSaved }: { quizId: string; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('quiz-editor');
  const problemText = useProblemText('quiz-editor');
  const [kind, setKind] = useState<Kind>('user');
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [allowance, setAllowance] = useState<TimeAllowance>('x1.5');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const adding = useAction();
  const texts = useKindTexts(kind);
  const allowanceLabel = useAllowanceLabel();

  const add = () => {
    if (!chosen) return setError(texts.required);
    setError('');
    const target = kind === 'user' ? { type: kind, userId: chosen.id } : { type: kind, groupId: chosen.id };
    void adding.run(async () => {
      try {
        await setQuizTimeException(quizId, { target, allowance });
        showToast({ tone: 'success', title: t('moreTime.add.done') });
        setChosen(null);
      } catch (failed) {
        const limit = isApiError(failed) && failed.errors?.some((e) => e.code === 'QUIZ_WITHOUT_TIME_LIMIT');
        setError(limit ? t('moreTime.add.noLimit') : problemText(failed));
      }
      await onSaved();
    });
  };

  return (
    <>
      <div className={styles.grid2}>
        <Select
          label={t('moreTime.add.kind')}
          placeholder={t('moreTime.add.kind')}
          options={[
            { id: 'user', label: t('moreTime.add.user.kind') },
            { id: 'group', label: t('moreTime.add.group.kind') },
          ]}
          value={kind}
          onChange={(key) => {
            setKind(key === 'group' ? 'group' : 'user');
            setChosen(null);
            setError('');
          }}
        />
        <Select
          label={t('moreTime.add.allowance')}
          placeholder={t('moreTime.add.allowance')}
          options={ALLOWANCES.map((id) => ({ id, label: allowanceLabel(id) }))}
          value={allowance}
          onChange={(key) => isAllowance(key) && setAllowance(key)}
        />
      </div>
      <div className={styles.exceptionActions}>
        <Button variant="secondary" onPress={() => setPicking(true)}>
          {texts.choose}
        </Button>
        <span>{chosen ? t('moreTime.add.chosen', { name: chosen.label }) : texts.none}</span>
        <Button id={ADD_ID} isPending={adding.pending !== null} pendingLabel={t('moreTime.add.pending')} onPress={add}>
          {t('moreTime.add.submit')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className={styles.exceptionError}>
          {error}
        </p>
      ) : null}
      {picking ? <Picker kind={kind} onPick={setChosen} onClose={() => setPicking(false)} /> : null}
    </>
  );
}

export default function TimeExceptions({ quizId }: { quizId: string }) {
  const { t } = useTranslation('quiz-editor');
  const problemText = useProblemText('quiz-editor');
  const titleId = useId();
  const targetLabel = useTargetLabel();
  const allowanceLabel = useAllowanceLabel();
  const queryClient = useQueryClient();
  const list = useListQuizTimeExceptions(quizId, { query: { refetchOnMount: 'always' } });
  const removing = useAction<string>();
  const [error, setError] = useState('');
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
      markRemoved({ id, at });
      showToast({ tone: 'success', title: t('moreTime.remove.done') });
      await reload();
    }, id);

  return (
    <section className={styles.panel} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.panelTitle}>
        {t('moreTime.title')}
      </h2>
      <p className={styles.hint}>{t('moreTime.intro')}</p>
      {list.isPending ? (
        <Skeleton label={t('moreTime.loading')} rows={2} />
      ) : !entries ? (
        <Notification
          tone="warning"
          title={t('moreTime.error')}
          action={
            <Button variant="secondary" onPress={() => void list.refetch()}>
              {t('moreTime.retry')}
            </Button>
          }
        >
          {problemText(list.error)}
        </Notification>
      ) : entries.length === 0 ? (
        <p className={styles.hint}>{t('moreTime.empty')}</p>
      ) : (
        <ul className={styles.rows} aria-label={t('moreTime.list')}>
          {entries.map((entry, at) => (
            <li key={entry.id} className={styles.exceptionRow}>
              <span>
                {targetLabel(entry)} · {allowanceLabel(entry.allowance)}
              </span>
              <Button
                id={removeId(entry.id)}
                variant="quiet"
                aria-label={t('moreTime.remove.label', { target: targetLabel(entry) })}
                isPending={removing.pending === entry.id}
                pendingLabel={t('moreTime.remove.pending')}
                onPress={() => remove(entry.id, at)}
              >
                {t('moreTime.remove.button')}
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
      <AddForm quizId={quizId} onSaved={reload} />
    </section>
  );
}
