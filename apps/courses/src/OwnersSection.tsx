import { useState } from 'react';
import { MAX_USER_QUERY, shortenQuery, useAction } from '@mish/api-client';
import { useSearchTeachers } from '@mish/api-client/users';
import { useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { isSearchable, useListFocus } from '@mish/access';
import { LazyDialog, LazySection, lazyRetry } from '@mish/ui/notification';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from './common/problem';
import { useDebounced } from './manage';
import styles from './courses.module.css';

const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/** The most owners a course has (CourseUpdate.ownerIds maxItems 50, CRS-031). */
const MAX_OWNERS = 50;
const removeId = (ownerId: string) => `course-owner-remove-${ownerId}`;
const same = (ownerId: string) => ownerId;
const ADD_OWNER_ID = 'course-owner-add';
const FORM_ID = 'course-owner-form';

/** What storing the owners ended with: done; or why not; `closed` = the page says it (a conflict). */
export type StoredOwners = { ok: true } | { ok: false; error: string } | { ok: false; closed: true };

/**
 * Co-owners of the course (Q15 yes, CRS-024): the owner (or an admin) adds teachers found by name or login
 * (`searchTeachers`, from 3 characters) and removes them; the last one cannot be removed (the button is off, and the
 * server says 400 anyway). Stored at once, as the grants are, and in the same way: a button that opens the form, and
 * a removal that says first what it takes.
 */
export function OwnersSection({
  ownerIds,
  ownerName,
  viewerId,
  viewerAdmin,
  unsaved,
  ownGrants,
  disabled,
  store,
  onNamed,
}: {
  ownerIds: readonly string[];
  ownerName: (id: string) => string;
  viewerId: string;
  viewerAdmin: boolean;
  /** The course's content has changes the bar has not saved. */
  unsaved: boolean;
  /** The viewer made a grant of this course (it stays when she leaves); undefined = not known. */
  ownGrants: boolean | undefined;
  disabled: boolean;
  store: (ownerIds: readonly string[]) => Promise<StoredOwners>;
  onNamed: (id: string, name: string) => void;
}) {
  const { t } = useTranslation('courses');
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
  const [addError, setAddError] = useState('');
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState('');
  const addition = useAction();
  const removal = useAction();
  // #415: searchTeachers `q` is at most 100 characters (a longer one is a 400); cut silently at a word.
  const search = useDebounced(shortenQuery(query, MAX_USER_QUERY).text);
  const found = useSearchTeachers({ q: search }, { query: { enabled: picking && isSearchable(search) } });
  const last = ownerIds.length <= 1;
  const self = removing === viewerId;
  // A removed row takes its focused "Odebrat" with it; the neighbour's is off for the last owner (useListFocus).
  const markRemoved = useListFocus(ownerIds, {
    idOf: same,
    buttonId: removeId,
    fallbackId: ADD_OWNER_ID,
    // The row may leave while the dialog is still open.
    also: removing,
  });
  const items = (found.data ?? [])
    .filter((teacher) => !ownerIds.includes(teacher.id))
    .map((teacher) => ({
      id: teacher.id,
      label: teacher.name ?? teacher.login ?? teacher.id,
      ...(teacher.login && teacher.name ? { secondary: teacher.login } : {}),
    }));

  const add = async () => {
    if (!chosen) return setAddError(t('owners.required'));
    setAddError('');
    const result = await store([...ownerIds, chosen.id]);
    if (!result.ok && 'error' in result) return setAddError(result.error);
    setAdding(false);
    setChosen(null);
    if (!result.ok) return;
    showToast({ tone: 'success', title: t('owners.added') });
    document.getElementById(ADD_OWNER_ID)?.focus();
  };

  // Not while the removal is on its way: its refusal is read in this dialog.
  const closeRemoval = () => {
    if (removal.pending === null) setRemoving(null);
  };

  const remove = async (id: string) => {
    setRemoveError('');
    markRemoved({ id, at: ownerIds.indexOf(id) });
    const result = await store(ownerIds.filter((owner) => owner !== id));
    if (!result.ok) {
      markRemoved(null);
      if ('error' in result) return setRemoveError(result.error);
    } else if (id !== viewerId || viewerAdmin) showToast({ tone: 'success', title: t('owners.removed') });
    setRemoving(null);
  };

  return (
    <section className={styles.card} aria-labelledby="course-owners-title">
      <h2 id="course-owners-title" className={styles.cardTitle}>
        {t('owners.title')}
      </h2>
      <p className={styles.muted}>{t('owners.help')}</p>
      <ul className={styles.rows} aria-label={t('owners.list')}>
        {ownerIds.map((id) => (
          <li key={id} className={styles.row}>
            <span className={styles.ownerName}>
              {id === viewerId ? t('owners.you', { name: ownerName(id) }) : ownerName(id)}
            </span>
            <Button
              id={removeId(id)}
              variant="quiet"
              isDisabled={last || disabled}
              aria-label={t('owners.remove', { name: ownerName(id) })}
              onPress={() => {
                setRemoveError('');
                setRemoving(id);
              }}
            >
              {t('owners.removeShort')}
            </Button>
          </li>
        ))}
      </ul>
      {last ? <p className={styles.muted}>{t('owners.lastNote')}</p> : null}
      <div className={styles.actions}>
        <Button
          id={ADD_OWNER_ID}
          variant="quiet"
          aria-expanded={adding}
          aria-controls={FORM_ID}
          isDisabled={ownerIds.length >= MAX_OWNERS}
          onPress={() => {
            setAdding(!adding);
            setChosen(null);
            setAddError('');
          }}
        >
          {t('owners.add')}
        </Button>
      </div>
      {adding ? (
        <form
          id={FORM_ID}
          className={styles.form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void addition.run(add);
          }}
        >
          <div className={styles.actions}>
            <Button
              variant="secondary"
              onPress={() => {
                setQuery('');
                setPicking(true);
              }}
            >
              {chosen ? t('owners.change') : t('owners.choose')}
            </Button>
            <p className={styles.muted}>{chosen ? t('owners.chosen', { name: chosen.name }) : t('owners.none')}</p>
          </div>
          {addError ? (
            <p role="alert" className={styles.error}>
              {addError}
            </p>
          ) : null}
          <div>
            <Button
              type="submit"
              isDisabled={disabled}
              isPending={addition.pending !== null}
              pendingLabel={t('owners.pending')}
            >
              {t('owners.submit')}
            </Button>
          </div>
        </form>
      ) : null}
      {picking ? (
        <LazySection onClose={() => setPicking(false)} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setPicking(false)}
            title={t('owners.picker.title')}
            closeLabel={t('picker.close')}
            searchLabel={t('owners.picker.search')}
            items={isSearchable(query) ? items : []}
            onSelect={(id) => {
              const teacher = found.data?.find((one) => one.id === id);
              if (teacher) {
                const name = teacher.name ?? teacher.login ?? teacher.id;
                onNamed(teacher.id, name);
                setChosen({ id: teacher.id, name });
                setAddError('');
              }
              setPicking(false);
            }}
            onSearchChange={setQuery}
            cancelLabel={t('picker.cancel')}
            confirmLabel={t('owners.picker.pick')}
            listLabel={t('owners.picker.list')}
            resultCount={(count) => t('owners.picker.count', { count })}
            note={fullNote(found.data)}
            empty={
              !isSearchable(query)
                ? { title: t('owners.picker.short.title'), description: t('owners.picker.short.text') }
                : found.isError
                  ? { title: t('owners.picker.error'), description: problemText(found.error) }
                  : { title: t('owners.picker.empty.title'), description: t('owners.picker.empty.text') }
            }
            hint={t('owners.picker.hint')}
          />
        </LazySection>
      ) : null}
      <LazyDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && closeRemoval()}
        role="alertdialog"
        title={self ? t('owners.confirm.titleSelf') : t('owners.confirm.title')}
        closeLabel={t('owners.confirm.close')}
        actions={() => (
          <>
            <Button variant="secondary" autoFocus onPress={closeRemoval}>
              {t('owners.confirm.keep')}
            </Button>
            <Button
              variant="danger"
              isPending={removal.pending !== null}
              pendingLabel={t('owners.confirm.pending')}
              onPress={() => removing && void removal.run(() => remove(removing))}
            >
              {self && !viewerAdmin ? t('owners.confirm.leave') : t('owners.confirm.remove')}
            </Button>
          </>
        )}
      >
        {removing ? (
          <>
            <p>
              {self
                ? viewerAdmin
                  ? t('owners.confirm.selfAdmin')
                  : t('owners.confirm.self')
                : t('owners.confirm.other', { name: ownerName(removing) })}
            </p>
            <p>{t('owners.confirm.keeps')}</p>
            {self && !viewerAdmin && ownGrants !== false ? (
              <p>{ownGrants ? t('owners.confirm.ownGrants') : t('owners.confirm.ownGrantsIfAny')}</p>
            ) : null}
            {self && !viewerAdmin && unsaved ? <p>{t('owners.confirm.unsaved')}</p> : null}
          </>
        ) : null}
        {removeError ? <p role="alert">{removeError}</p> : null}
      </LazyDialog>
    </section>
  );
}
