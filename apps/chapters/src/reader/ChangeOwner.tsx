import { lazy, Suspense, useEffect, useState } from 'react';
import { isApiError, shortenQuery } from '@mish/api-client';
import { changeChapterOwner, type Chapter } from '@mish/api-client/chapters';
import { useListUsers } from '@mish/api-client/users';
import { listUsersQueryQMax } from '@mish/api-client/users/zod';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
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

/** The 422 of an owner who is not a known teacher (`errors[].code`, common.yaml OwnerChange). */
export const isNotTeacher = (error: unknown): boolean =>
  isApiError(error) && error.status === 422 && !!error.errors?.some((e) => e.code === 'OWNER_NOT_TEACHER');

/**
 * "Změnit vlastníka" (#113, admin only: the button does not exist for anyone else, and the API refuses them anyway):
 * pick a teacher who has signed in at least once (`listUsers`, R32), confirm, done. Only `ownerId` changes (D6); the
 * previous owner keeps reading the chapter (R35) but can no longer edit it.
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

  useEffect(() => {
    // #415: listUsers `q` is at most 100 characters (a longer one is a 400); cut silently at a word, the box keeps all.
    const timer = setTimeout(() => setDebounced(shortenQuery(search, listUsersQueryQMax).text), 250);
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
  };
  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await changeChapterOwner(chapter.id ?? '', { ownerId: picked.id, version: chapter.version ?? 1 });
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
        <p>{t('owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
        {error ? <p role="alert">{isNotTeacher(error) ? t('owner.notTeacher') : problemText(error)}</p> : null}
      </LazyDialog>
    </>
  );
}
