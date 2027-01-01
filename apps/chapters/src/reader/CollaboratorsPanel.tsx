import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import {
  deleteChapterCollaborator,
  getListChapterAccessGrantsQueryKey,
  getListChapterCollaboratorsQueryKey,
  listChapterCollaborators,
  putChapterCollaborator,
  useListChapterCollaborators,
  type ChapterCollaborator,
  type CollaboratorRight,
} from '@mish/api-client/chapters';
import { useSearchTeachers } from '@mish/api-client/users';
import { confirmedWrite, isSearchable, useConfirmedWrite, useListFocus } from '@mish/access';
import { useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useDebouncedValue } from '@mish/ui/filter-combo-box';
import { Notification, LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import styles from './AccessPanel.module.css';
import { CollaboratorImpact } from './CollaboratorImpact';

const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/** CRS-034: at most 50 collaborators (ChapterCollaboratorList maxItems). */
const MAX_COLLABORATORS = 50;
const ADD_ID = 'collaborator-add';
const removeId = (userId: string) => `collaborator-remove-${userId}`;
const userIdOf = (c: ChapterCollaborator) => c.userId;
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
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const list = useListChapterCollaborators(chapterId, { query: { enabled: chapterId !== '' } });
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const search = useDebouncedValue(shortenQuery(query, MAX_USER_QUERY).text, 250);
  const found = useSearchTeachers({ q: search }, { query: { enabled: picking && isSearchable(search) } });
  const removal = useConfirmedWrite<ChapterCollaborator>();
  const { target: removing, setTarget: setRemoving, error: removeError, setError: setRemoveError } = removal;
  // The title names what failed, or whose result is not known: adding a collaborator, or changing a right (#394).
  const [failure, setFailure] = useState<{ title: string; text: string } | null>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const failureTextId = `${useId()}-failure`;
  useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);
  // A removed row takes its "Odebrat" with it (useListFocus); "Přidat spolupracovníka" when none is left.
  const elements = list.data?.elements ?? [];
  const markRemoved = useListFocus(list.data?.elements, { idOf: userIdOf, buttonId: removeId, fallbackId: ADD_ID });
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

  // As AccessPanel: a closed dialog whose "Odebrat" has gone meanwhile leaves the keyboard on the panel's heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const goneRef = useRef(false);
  useEffect(() => {
    if (removing || !goneRef.current) return;
    goneRef.current = false;
    headingRef.current?.focus();
  }, [removing]);
  const closeRemove = () => {
    goneRef.current = list.isError || !elements.some((c) => c.userId === removing?.userId);
    setRemoving(null);
  };

  const key = getListChapterCollaboratorsQueryKey(chapterId);
  const label = (c: ChapterCollaborator) =>
    c.name ?? c.login ?? t('collaborators.unknown', { tail: c.userId.slice(-6) });

  /**
   * #679: a write without an answer: the list is read again and put on the page. True when it shows what was asked
   * for; without a list the page reads it again itself.
   */
  const confirmed = async (holds: (now: readonly ChapterCollaborator[]) => boolean) => {
    // eslint-disable-next-line mish/no-dropped-rejection -- without the list the page reads it again, see above
    const found = await listChapterCollaborators(chapterId).catch(() => undefined);
    if (found) queryClient.setQueryData(key, found);
    else void queryClient.invalidateQueries({ queryKey: key });
    return found !== undefined && holds(found.elements);
  };

  const add = async (userId: string) => {
    setPicking(false);
    setFailure(null);
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setFailure({ title: t('collaborators.failed'), text: t('offline') });
    const added = () => showToast({ tone: 'success', title: t('collaborators.added') });
    await confirmedWrite({
      send: () => putChapterCollaborator(chapterId, userId, { right: 'share' }),
      holds: () => {
        // Before the read, which puts the list on the page; an add that is not confirmed takes no focus later.
        addedRef.current = userId;
        return confirmed((now) => now.some((c) => c.userId === userId));
      },
      done: (answer) => {
        if ('value' in answer) {
          addedRef.current = userId;
          queryClient.setQueryData(key, answer.value);
        }
        added();
      },
      unknown: () => {
        addedRef.current = null;
        setFailure({ title: t('collaborators.addUnknown'), text: t('retrySafe') });
      },
      refused: (error) => {
        const refused = refusal(error);
        const text = refused ? refusalText(refused) : problemText(error);
        setFailure({ title: t('collaborators.failed'), text });
      },
    });
  };

  const changeRight = async (c: ChapterCollaborator, right: CollaboratorRight) => {
    if (right === c.right) return;
    setFailure(null);
    if (!navigator.onLine) return setFailure({ title: t('collaborators.changeFailed'), text: t('offline') });
    const changed = () => showToast({ tone: 'success', title: t('collaborators.rightChanged', { name: label(c) }) });
    await confirmedWrite({
      send: () => putChapterCollaborator(chapterId, c.userId, { right }),
      holds: () => confirmed((now) => now.some((n) => n.userId === c.userId && n.right === right)),
      done: (answer) => {
        if ('value' in answer) queryClient.setQueryData(key, answer.value);
        changed();
      },
      unknown: () => setFailure({ title: t('collaborators.changeUnknown'), text: t('retrySafe') }),
      refused: async (error) => {
        const refused = refusal(error);
        const text = refused ? refusalText(refused) : problemText(error);
        setFailure({ title: t('collaborators.changeFailed'), text });
        await queryClient.invalidateQueries({ queryKey: key });
      },
    });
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

  const confirmRemove = () =>
    removal.write(t('offline'), ({ userId }) => {
      const at = elements.findIndex((c) => c.userId === userId);
      return {
        send: () => deleteChapterCollaborator(chapterId, userId),
        holds: () => {
          markRemoved({ at });
          return confirmed((now) => !now.some((c) => c.userId === userId));
        },
        done: async (answer) => {
          if ('value' in answer) markRemoved({ at });
          setRemoving(null);
          showToast({ tone: 'success', title: t('collaborators.remove.done') });
          // Their course grants stop applying at once: "Zpřístupnění" beside this panel must not go on showing them.
          void queryClient.invalidateQueries({ queryKey: getListChapterAccessGrantsQueryKey(chapterId) });
          if ('lost' in answer) return;
          await queryClient.invalidateQueries({ queryKey: key });
          // Gone from the list before this try (a lost answer of an earlier one): no new list moves the keyboard.
          if (at < 0) document.getElementById(ADD_ID)?.focus();
        },
        unknown: () => {
          markRemoved(null);
          setRemoveError(`${t('collaborators.remove.unknown')}. ${t('retrySafe')}`);
        },
        refused: (error) => setRemoveError(problemText(error)),
      };
    });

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
      <h2 id="collaborators-title" ref={headingRef} tabIndex={-1} className={styles.title}>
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
                  value={c.right}
                  onChange={(key) => {
                    if (isRight(key)) void changeRight(c, key);
                  }}
                />
              )}
              {readOnly ? null : (
                <Button
                  id={removeId(c.userId)}
                  variant="quiet"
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
        <div ref={failureRef} tabIndex={-1} role="group" aria-label={failure.title} aria-describedby={failureTextId}>
          <Notification tone="danger" live="off" title={failure.title}>
            <p id={failureTextId}>{failure.text}</p>
          </Notification>
        </div>
      ) : null}
      {readOnly ? null : (
        <div className={styles.toolbar}>
          <Button
            id={ADD_ID}
            variant="quiet"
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
            note={fullNote(found.data)}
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
        onOpenChange={(open) => !open && closeRemove()}
        role="alertdialog"
        title={t('collaborators.remove.title')}
        closeLabel={t('collaborators.remove.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={closeRemove}>
              {t('collaborators.remove.cancel')}
            </Button>
            <Button
              isPending={removal.pending}
              pendingLabel={t('collaborators.remove.pending')}
              onPress={confirmRemove}
            >
              {t('collaborators.remove.confirm')}
            </Button>
          </>
        )}
      >
        {removing ? <p>{t('collaborators.remove.text', { name: label(removing) })}</p> : null}
        {removing ? <CollaboratorImpact chapterId={chapterId} userId={removing.userId} /> : null}
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
