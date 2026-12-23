import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import {
  deleteChapterCollaborator,
  getListChapterCollaboratorsQueryKey,
  putChapterCollaborator,
  useListChapterCollaborators,
  type ChapterCollaborator,
  type CollaboratorRight,
} from '@mish/api-client/chapters';
import { useSearchTeachers } from '@mish/api-client/users';
import { isSearchable } from '@mish/access';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useDebouncedValue } from '@mish/ui/filter-combo-box';
import { Notification, LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import styles from './AccessPanel.module.css';

const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/** CRS-034: at most 50 collaborators (ChapterCollaboratorList maxItems). */
const MAX_COLLABORATORS = 50;
const ADD_ID = 'collaborator-add';
const removeId = (userId: string) => `collaborator-remove-${userId}`;
const RIGHTS: readonly CollaboratorRight[] = ['share', 'edit'];
const isRight = (key: unknown): key is CollaboratorRight => RIGHTS.includes(key as CollaboratorRight);

/** The refusal of a share as the owner's sentence (CRS-034); null = the generic problem text. */
const refusal = (error: unknown): { code: string; max?: number } | null => {
  if (!isApiError(error) || error.status !== 422) return null;
  const field = error.errors?.find((e) => e.code.startsWith('COLLABORATOR_'));
  if (!field) return null;
  const max = Number(field.params?.['maxCollaborators']);
  return Number.isFinite(max) ? { code: field.code, max } : { code: field.code };
};

/**
 * "Spolupracovníci" of a chapter (ADR 0010 R99, R103, #393): the teachers the owner shares the chapter with. A teacher
 * with the right "Smí použít v kurzech" (`share`) adds the chapter to her courses and her course grants reach it
 * (R100); taking the right away ends that at once (R102). Only the owner and the admin see the panel (the page renders
 * it for them; the API decides anyway, T-B9-10). Teachers are found by name or login (`searchTeachers`, from 3
 * characters), as a course's co-owners are. A refused share is a focused notice that is not a live region too (as the
 * Moodle import's outcome): read once, by the focus.
 *
 * Step 2 (#394, R106): each row has a right – "Sdílet" (`share`) or "Upravovat" (`edit`, a co-author who edits the
 * content, imports into it and restores its history, but never publishes, deletes or manages access, O1, O4). A new
 * collaborator starts with `share`; the owner raises or lowers the right in the row (the select keeps the focus). A
 * co-author sees the list read-only (`readOnly`, O6): no rights to change, nobody to add or remove.
 */
export default function CollaboratorsPanel({
  chapterId,
  ownerId,
  readOnly = false,
}: {
  chapterId: string;
  ownerId: string | null;
  readOnly?: boolean;
}) {
  const { t } = useTranslation('access');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const list = useListChapterCollaborators(chapterId, { query: { enabled: chapterId !== '' } });
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const search = useDebouncedValue(shortenQuery(query, MAX_USER_QUERY).text, 250);
  const found = useSearchTeachers({ q: search }, { query: { enabled: picking && isSearchable(search) } });
  const [removing, setRemoving] = useState<ChapterCollaborator | null>(null);
  const [removeError, setRemoveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The failure's title names what failed: adding a collaborator, or changing a right (#394).
  const [failedChange, setFailedChange] = useState(false);
  const failureRef = useRef<HTMLDivElement>(null);
  const failureTextId = `${useId()}-failure`;
  useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);
  // As OwnersSection and CourseAccess (#385, #437): the removed row took its "Odebrat" with it, so the keyboard moves to
  // the row now in its place (or the one above), or to "Přidat spolupracovníka" when none is left – never <body>.
  const removedAtRef = useRef<number | null>(null);
  const elements = list.data?.elements ?? [];
  useEffect(() => {
    const at = removedAtRef.current;
    if (at === null || !list.data) return;
    removedAtRef.current = null;
    const neighbour = list.data.elements[Math.min(at, list.data.elements.length - 1)];
    document.getElementById(neighbour ? removeId(neighbour.userId) : ADD_ID)?.focus();
  }, [list.data]);
  // After an add the keyboard goes back to "Přidat spolupracovníka" – unless that add was the 50th and the button is now
  // off (as OwnersSection): then to the new row's "Odebrat", never <body>.
  const addedRef = useRef<string | null>(null);
  useEffect(() => {
    const userId = addedRef.current;
    if (userId === null || !list.data) return;
    addedRef.current = null;
    const button = document.getElementById(ADD_ID);
    (button && !button.hasAttribute('disabled') ? button : document.getElementById(removeId(userId)))?.focus();
  }, [list.data]);

  const key = getListChapterCollaboratorsQueryKey(chapterId);
  const label = (c: ChapterCollaborator) =>
    c.name ?? c.login ?? t('collaborators.unknown', { tail: c.userId.slice(-6) });

  const add = async (userId: string) => {
    setPicking(false);
    setFailure(null);
    try {
      const after = await putChapterCollaborator(chapterId, userId, { right: 'share' });
      addedRef.current = userId;
      queryClient.setQueryData(key, after);
      showToast({ tone: 'success', title: t('collaborators.added') });
    } catch (error) {
      const refused = refusal(error);
      setFailedChange(false);
      setFailure(refused ? refusalText(refused) : problemText(error));
    }
  };

  const changeRight = async (c: ChapterCollaborator, right: CollaboratorRight) => {
    if (right === c.right) return;
    setFailure(null);
    try {
      const after = await putChapterCollaborator(chapterId, c.userId, { right });
      queryClient.setQueryData(key, after);
      showToast({ tone: 'success', title: t('collaborators.rightChanged', { name: label(c) }) });
    } catch (error) {
      const refused = refusal(error);
      setFailedChange(true);
      setFailure(refused ? refusalText(refused) : problemText(error));
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const refusalText = (refused: { code: string; max?: number }) => {
    switch (refused.code) {
      case 'COLLABORATOR_NOT_TEACHER':
        return t('collaborators.errors.COLLABORATOR_NOT_TEACHER');
      case 'COLLABORATOR_IS_OWNER':
        return t('collaborators.errors.COLLABORATOR_IS_OWNER');
      default:
        return t('collaborators.errors.COLLABORATOR_LIMIT_REACHED', { max: refused.max ?? MAX_COLLABORATORS });
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    setRemoveError('');
    try {
      await deleteChapterCollaborator(chapterId, removing.userId);
      removedAtRef.current = elements.findIndex((c) => c.userId === removing.userId);
      setRemoving(null);
      showToast({ tone: 'success', title: t('collaborators.remove.done') });
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      setRemoveError(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const taken = new Set([...elements.map((c) => c.userId), ...(ownerId ? [ownerId] : [])]);
  const items = (found.data ?? [])
    .filter((teacher) => !taken.has(teacher.id))
    .map((teacher) => ({
      id: teacher.id,
      label: teacher.name ?? teacher.login ?? teacher.id,
      ...(teacher.login && teacher.name ? { secondary: teacher.login } : {}),
    }));

  return (
    <section className={styles.panel} aria-labelledby="collaborators-title">
      <h2 id="collaborators-title" className={styles.title}>
        {t('collaborators.title')}
      </h2>
      <p className={styles.intro}>{readOnly ? t('collaborators.readOnly') : t('collaborators.intro')}</p>
      {list.isPending ? (
        <div className={styles.slot}>
          <Skeleton label={t('collaborators.loading')} rows={2} />
        </div>
      ) : list.isError ? (
        <Notification
          tone="danger"
          title={t('collaborators.error')}
          action={
            <Button variant="secondary" onPress={() => void list.refetch()}>
              {t('retry')}
            </Button>
          }
        >
          {problemText(list.error)}
        </Notification>
      ) : elements.length === 0 ? (
        <p>{t('collaborators.empty')}</p>
      ) : (
        <ul className={styles.rows} aria-label={t('collaborators.list')}>
          {elements.map((c) => (
            <li key={c.userId} className={styles.row}>
              <div className={styles.main}>
                <p className={styles.target}>{label(c)}</p>
                {readOnly ? (
                  <p className={styles.meta}>
                    {c.right === 'edit' ? t('collaborators.right.edit') : t('collaborators.right.share')}
                  </p>
                ) : null}
              </div>
              {readOnly ? null : (
                <Select
                  label={t('collaborators.right.label', { name: label(c) })}
                  placeholder={t('collaborators.right.label', { name: label(c) })}
                  options={[
                    { id: 'share', label: t('collaborators.right.option.share') },
                    { id: 'edit', label: t('collaborators.right.option.edit') },
                  ]}
                  selectedKey={c.right}
                  onSelectionChange={(key) => {
                    if (isRight(key)) void changeRight(c, key);
                  }}
                />
              )}
              {readOnly ? null : (
                <Button
                  id={removeId(c.userId)}
                  variant="secondary"
                  aria-label={t('collaborators.remove.label', { name: label(c) })}
                  onPress={() => {
                    setRemoveError('');
                    setRemoving(c);
                  }}
                >
                  {t('collaborators.remove.button')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {failure ? (
        <div
          ref={failureRef}
          tabIndex={-1}
          role="group"
          aria-label={failedChange ? t('collaborators.changeFailed') : t('collaborators.failed')}
          aria-describedby={failureTextId}
        >
          <Notification
            tone="danger"
            live="off"
            title={failedChange ? t('collaborators.changeFailed') : t('collaborators.failed')}
          >
            <p id={failureTextId}>{failure}</p>
          </Notification>
        </div>
      ) : null}
      {readOnly ? null : (
        <div className={styles.toolbar}>
          <Button
            id={ADD_ID}
            variant="secondary"
            isDisabled={elements.length >= MAX_COLLABORATORS}
            onPress={() => {
              setQuery('');
              setFailure(null);
              setPicking(true);
            }}
          >
            {t('collaborators.add')}
          </Button>
        </div>
      )}

      {picking ? (
        <LazySection onClose={() => setPicking(false)} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setPicking(false)}
            title={t('collaborators.picker.title')}
            closeLabel={t('collaborators.picker.close')}
            searchLabel={t('collaborators.picker.search')}
            items={isSearchable(query) ? items : []}
            onSelect={(id) => void add(id)}
            onSearchChange={setQuery}
            cancelLabel={t('collaborators.picker.cancel')}
            confirmLabel={t('collaborators.picker.pick')}
            listLabel={t('collaborators.picker.list')}
            resultCount={(count) => t('collaborators.picker.count', { count })}
            empty={
              !isSearchable(query)
                ? { title: t('collaborators.picker.short.title'), description: t('collaborators.picker.short.text') }
                : found.isError
                  ? { title: t('collaborators.picker.error'), description: problemText(found.error) }
                  : { title: t('collaborators.picker.empty.title'), description: t('collaborators.picker.empty.text') }
            }
            hint={t('collaborators.picker.hint')}
          />
        </LazySection>
      ) : null}

      <LazyDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        role="alertdialog"
        title={t('collaborators.remove.title')}
        closeLabel={t('collaborators.remove.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setRemoving(null)}>
              {t('collaborators.remove.cancel')}
            </Button>
            <Button
              isPending={busy}
              pendingLabel={t('collaborators.remove.pending')}
              onPress={() => void confirmRemove()}
            >
              {t('collaborators.remove.confirm')}
            </Button>
          </>
        )}
      >
        {removing ? <p>{t('collaborators.remove.text', { name: label(removing) })}</p> : null}
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
