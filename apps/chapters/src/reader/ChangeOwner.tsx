import { useEffect, useRef, useState } from 'react';
import { failureOutcome, isApiError, MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { changeChapterOwner, getChapter, listChapterCollaborators, type Chapter } from '@mish/api-client/chapters';
import { useListUsers } from '@mish/api-client/users';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Checkbox } from '@mish/ui/checkbox';
import { showToast } from '@mish/ui/toast';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { useProblemText } from '../common/problem';

// The picker (React Aria list box and dialog) loads when an administrator first opens it, never with the page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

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
  /** #679: what is said when there is no answer about the change, or nothing could be sent. */
  const [unsure, setUnsure] = useState('');
  /** What a try without an answer asked for: the server may hold that change, whatever the next one is told. */
  const lostRef = useRef<{ ownerId: string; version: number; keep: string | null }>(undefined);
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
    setUnsure('');
    setKeep(false);
  };
  // The option only means something for a previous owner other than the new one (the box is shown only then).
  const keepEffective = keep && !!chapter.ownerId && chapter.ownerId !== picked?.id;
  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    setUnsure('');
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) {
      setBusy(false);
      return setUnsure(t('owner.offline'));
    }
    // The page shows another version than the lost try was read in: that try is over.
    if (lostRef.current && lostRef.current.version !== (chapter.version ?? 1)) lostRef.current = undefined;
    /** `keptAs`: the change was an earlier try's, with "keep" other than asked for now. */
    const done = (keptAs?: 'kept' | 'keptNot') => {
      lostRef.current = undefined;
      const title = t('owner.done', { name, owner: picked.name });
      if (keptAs === undefined) showToast({ tone: 'success', title });
      else
        showToast({
          tone: 'warning',
          title,
          description: keptAs === 'kept' ? t('owner.keep.kept') : t('owner.keep.keptNot'),
        });
      close();
      onChanged();
    };
    const asked = {
      ownerId: picked.id,
      version: chapter.version ?? 1,
      keep: keepEffective ? (chapter.ownerId ?? null) : null,
    };
    // Read back: the owner chosen, one version on, and with "keep" the previous owner as a co-author.
    const stored = async (lost: typeof asked): Promise<boolean | undefined> => {
      try {
        const found = await getChapter(chapter.id ?? '');
        if (found.ownerId !== lost.ownerId || found.version !== lost.version + 1) return false;
        if (lost.keep === null) return true;
        const { elements } = await listChapterCollaborators(chapter.id ?? '');
        return elements.some((c) => c.userId === lost.keep && c.right === 'edit');
      } catch {
        return undefined; // It cannot be read.
      }
    };
    try {
      await changeChapterOwner(chapter.id ?? '', {
        ownerId: picked.id,
        version: chapter.version ?? 1,
        ...(keepEffective ? { keepPreviousOwnerAs: 'edit' as const } : {}),
      });
      done();
    } catch (failure) {
      const unanswered = failureOutcome(failure) === 'unanswered';
      // A refusal of a later try may be of the version that the lost one has already moved.
      if (unanswered) lostRef.current = asked;
      const lost = lostRef.current;
      const found = lost && (await stored(lost));
      if (found && lost) {
        if (lost.keep === asked.keep) return done();
        return done(lost.keep === null ? 'keptNot' : 'kept');
      }
      // Without an answer, or a conflict that may be with the lost try itself and nothing can be read.
      if (unanswered || (lost && found === undefined && isApiError(failure) && failure.status === 409))
        return setUnsure(`${t('owner.unknown')}. ${t('owner.checkState')}`);
      // Refused, and what is there is not what the lost try asked for: that try is over.
      if (found === false) lostRef.current = undefined;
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
          setUnsure('');
          setKeep(false);
          setStep('pick');
        }}
      >
        {t('owner.button')}
      </Button>
      {step === 'pick' ? (
        <LazySection onClose={() => setStep((current) => (current === 'pick' ? null : current))} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setStep((current) => (current === 'pick' ? null : current))}
            title={t('owner.title', { name })}
            closeLabel={t('owner.close')}
            searchLabel={t('owner.search')}
            items={items}
            {...(chapter.ownerId ? { selectedId: chapter.ownerId } : {})}
            onSelect={(id) => {
              // Another person: the lost try is not what is asked any more.
              if (lostRef.current && lostRef.current.ownerId !== id) lostRef.current = undefined;
              // A new pick (also after "Zpět") starts with the option off (O5: off by default).
              setKeep(false);
              const user = users.data?.elements.find((u) => u.id === id);
              setPicked({ id, name: user?.name ?? id });
              setUnsure('');
              setError(null);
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
        </LazySection>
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
        {unsure ? <p role="alert">{unsure}</p> : null}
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
