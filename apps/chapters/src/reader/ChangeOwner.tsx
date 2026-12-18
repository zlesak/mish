import { lazy, Suspense, useEffect, useState } from 'react';
import { isApiError, MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { changeChapterOwner, type Chapter } from '@mish/api-client/chapters';
import { useListUsers } from '@mish/api-client/users';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Checkbox } from '@mish/ui/checkbox';
import { showToast } from '@mish/ui/toast';
import type { DialogProps } from '@mish/ui/dialog';
import { useProblemText } from '../common/problem';

// The dialog's overlay stack loads on first open, like the picker, so the reader's route keeps its budget.
const Dialog = lazy(() => import('@mish/ui/dialog').then((m) => ({ default: m.Dialog })));
function LazyDialog(props: DialogProps) {
  if (!props.isOpen) return null;
  return (
    <Suspense fallback={null}>
      <Dialog {...props} />
    </Suspense>
  );
}

// The picker (React Aria list box and dialog) loads when an administrator first opens it, never with the page.
const SelectDialog = lazy(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

type Step = null | 'pick' | 'confirm';

/** The 422 of `keepPreviousOwnerAs` (O5): the previous owner is no known teacher, or the list is full. */
const keepRefusal = (error: unknown): string | null => {
  if (!isApiError(error) || error.status !== 422) return null;
  return error.errors?.find((e) => e.pointer === '/keepPreviousOwnerAs')?.code ?? null;
};

/** The 422 of an owner who is not a known teacher (`errors[].code`, common.yaml OwnerChange). */
export const isNotTeacher = (error: unknown): boolean =>
  isApiError(error) && error.status === 422 && !!error.errors?.some((e) => e.code === 'OWNER_NOT_TEACHER');

/**
 * "Změnit vlastníka" (#113, admin only: the button does not exist for anyone else, and the API refuses them anyway):
 * pick a teacher who has signed in at least once (`listUsers`, R32), confirm, done. Only `ownerId` changes (D6); the
 * previous owner keeps reading the chapter (R35) but can no longer edit it – unless the admin ticks "Ponechat předchozímu
 * vlastníkovi právo upravovat" (ADR 0010 O5, off by default): then the previous owner becomes a co-author (`edit`).
 */
export function ChangeOwner({
  chapter,
  isAdmin,
  onChanged,
}: {
  chapter: Chapter;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const [step, setStep] = useState<Step>(null);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [keep, setKeep] = useState(false);

  useEffect(() => {
    // #415: listUsers `q` is at most 100 characters (a longer one is a 400); cut silently at a word, the box keeps all.
    const timer = setTimeout(() => setDebounced(shortenQuery(search, MAX_USER_QUERY).text), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const users = useListUsers(
    { role: 'teacher', size: 50, ...(debounced ? { q: debounced } : {}) },
    { query: { enabled: isAdmin && step === 'pick' } },
  );
  if (!isAdmin) return null;

  const name = chapter.name ?? t('common.unnamed');
  const items = (users.data?.elements ?? []).map((user) => ({ id: user.id, label: user.name }));
  const close = () => {
    setStep(null);
    setPicked(null);
    setError(null);
    setKeep(false);
  };
  // The option only means something for a previous owner other than the new one (the box is shown only then).
  const keepEffective = keep && !!chapter.ownerId && chapter.ownerId !== picked?.id;
  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await changeChapterOwner(chapter.id ?? '', {
        ownerId: picked.id,
        version: chapter.version ?? 1,
        ...(keepEffective ? { keepPreviousOwnerAs: 'edit' as const } : {}),
      });
      showToast({ tone: 'success', title: t('owner.done', { name, owner: picked.name }) });
      close();
      onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        onPress={() => {
          setSearch('');
          setPicked(null);
          setError(null);
          setKeep(false);
          setStep('pick');
        }}
      >
        {t('owner.button')}
      </Button>
      {step === 'pick' ? (
        <Suspense fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setStep((current) => (current === 'pick' ? null : current))}
            title={t('owner.title', { name })}
            closeLabel={t('owner.close')}
            searchLabel={t('owner.search')}
            items={items}
            {...(chapter.ownerId ? { selectedId: chapter.ownerId } : {})}
            onSelect={(id) => {
              // A new pick (also after "Zpět") starts with the option off (O5: off by default).
              setKeep(false);
              const user = users.data?.elements.find((u) => u.id === id);
              setPicked({ id, name: user?.name ?? id });
              setStep('confirm');
            }}
            onSearchChange={setSearch}
            cancelLabel={t('owner.cancel')}
            confirmLabel={t('owner.pick')}
            listLabel={t('owner.list')}
            resultCount={(count) => t('owner.count', { count })}
            empty={{
              title: users.isError ? t('owner.error') : t('owner.empty.title'),
              description: users.isError ? problemText(users.error) : t('owner.empty.text'),
            }}
            hint={t('owner.hint')}
          />
        </Suspense>
      ) : null}
      <LazyDialog
        isOpen={step === 'confirm'}
        onOpenChange={(open) => !open && close()}
        role="alertdialog"
        title={t('owner.confirm.title')}
        closeLabel={t('owner.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setStep('pick')}>
              {t('owner.confirm.back')}
            </Button>
            <Button isPending={busy} pendingLabel={t('owner.changing')} onPress={() => void confirm()}>
              {t('owner.confirm.button')}
            </Button>
          </>
        )}
      >
        <p>
          {keepEffective
            ? t('owner.confirm.textKeep', { name, owner: picked?.name ?? '' })
            : t('owner.confirm.text', { name, owner: picked?.name ?? '' })}
        </p>
        {chapter.ownerId && chapter.ownerId !== picked?.id ? (
          <Checkbox
            label={t('owner.keep.label')}
            description={t('owner.keep.description')}
            checked={keep}
            onChange={setKeep}
          />
        ) : null}
        {error ? (
          <p role="alert">
            {isNotTeacher(error)
              ? t('owner.notTeacher')
              : keepRefusal(error) === 'COLLABORATOR_LIMIT_REACHED'
                ? t('owner.keep.limit')
                : keepRefusal(error)
                  ? t('owner.keep.notTeacher')
                  : problemText(error)}
          </p>
        ) : null}
      </LazyDialog>
    </>
  );
}
