import { useEffect, useRef, useState, type RefObject } from 'react';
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
  openerRef,
}: {
  chapter: Chapter;
  isAdmin: boolean;
  onChanged: () => void;
  /** Held by the reader, which starts again from a new version: the button of the new page takes the keyboard. */
  openerRef?: RefObject<boolean>;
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
  /**
   * What the tries without an answer asked for. All were sent over one version, so the server holds at most one of them,
   * whatever a later try is told or asks for.
   */
  const lostRef = useRef<{ ownerId: string; name: string; version: number; keep: string | null }[]>([]);
  // The dialog opens from the picker, which is gone by then: it has nothing to give the keyboard back to.
  const [closed, setClosed] = useState<object>();
  useEffect(() => {
    if (closed) document.querySelector<HTMLElement>('[data-opens="owner"]')?.focus();
  }, [closed]);
  useEffect(() => {
    if (!openerRef?.current || document.activeElement !== document.body) return;
    openerRef.current = false;
    document.querySelector<HTMLElement>('[data-opens="owner"]')?.focus();
  }, [openerRef]);
  /** The chapter as this dialog has read it after a change it did not make now: the next press goes from there. */
  const [read, setRead] = useState<Chapter>();
  const now = read && (read.version ?? 1) > (chapter.version ?? 1) ? read : chapter;
  /** The page behind the dialog is older than that. It reads the chapter, and starts again, once the dialog closes. */
  const staleRef = useRef(false);
  const reread = () => {
    staleRef.current = false;
    if (openerRef) openerRef.current = true;
    onChanged();
  };
  useEffect(() => {
    if (step === null && staleRef.current) reread();
  });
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
    setClosed({});
  };
  // The option only means something for a previous owner other than the new one (the box is shown only then).
  const keepEffective = keep && !!now.ownerId && now.ownerId !== picked?.id;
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
    // The page shows another version than the lost tries were sent over: they are over.
    if (lostRef.current[0] && lostRef.current[0].version !== (now.version ?? 1)) lostRef.current = [];
    /** `keptAs`: the change was an earlier try's, with "keep" other than asked for now. */
    const done = (keptAs?: 'kept' | 'keptNot') => {
      lostRef.current = [];
      const title = t('owner.done', { name, owner: picked.name });
      if (keptAs === undefined) showToast({ tone: 'success', title });
      else
        showToast({
          tone: 'warning',
          title,
          description: keptAs === 'kept' ? t('owner.keep.kept') : t('owner.keep.keptNot'),
        });
      close();
      reread();
    };
    let seen: Chapter | undefined;
    const readAgain = async () => {
      const found = seen ?? (await getChapter(chapter.id ?? '').catch(() => undefined));
      if (found) setRead(found);
      staleRef.current = true;
      setKeep(false);
      return found;
    };
    const asked = {
      ownerId: picked.id,
      name: picked.name,
      version: now.version ?? 1,
      keep: keepEffective ? (now.ownerId ?? null) : null,
    };
    // Read back: which try is stored (its owner, one version on, and with "keep" the previous owner as a co-author).
    const stored = async (tries: readonly (typeof asked)[]) => {
      try {
        const found = await getChapter(chapter.id ?? '');
        seen = found;
        const owned = tries.filter((o) => found.ownerId === o.ownerId && found.version === o.version + 1);
        if (owned.some((o) => o.keep !== null)) {
          const { elements } = await listChapterCollaborators(chapter.id ?? '');
          const kept = owned.find((o) => elements.some((c) => c.userId === o.keep && c.right === 'edit'));
          if (kept) return kept;
        }
        return owned.find((o) => o.keep === null) ?? false;
      } catch {
        return undefined; // It cannot be read.
      }
    };
    try {
      await changeChapterOwner(chapter.id ?? '', {
        ownerId: picked.id,
        version: now.version ?? 1,
        ...(keepEffective ? { keepPreviousOwnerAs: 'edit' as const } : {}),
      });
      done();
    } catch (failure) {
      const unanswered = failureOutcome(failure) === 'unanswered';
      // A refusal of a later try may be of the version that a lost one has already moved.
      if (unanswered) lostRef.current = [...lostRef.current, asked];
      const tries = lostRef.current;
      const found = tries.length > 0 ? await stored(tries) : undefined;
      if (found) {
        if (found.ownerId !== asked.ownerId) {
          // An earlier try made somebody else the owner: that is read, and the next press goes on from there.
          lostRef.current = [];
          await readAgain();
          return setUnsure(t('owner.earlier', { owner: found.name }));
        }
        if (found.keep === asked.keep) return done();
        return done(found.keep === null ? 'keptNot' : 'kept');
      }
      // Without an answer, or a conflict that may be with a lost try itself and nothing can be read.
      if (unanswered || (tries.length > 0 && found === undefined && isApiError(failure) && failure.status === 409))
        return setUnsure(`${t('owner.unknown')}. ${t('owner.checkState')}`);
      // Refused, and what is there is not what a lost try asked for: those are over.
      if (found === false) lostRef.current = [];
      // Somebody else's change.
      if (isApiError(failure) && failure.status === 409 && (await readAgain())) return setUnsure(t('owner.conflict'));
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        data-opens="owner"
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
            {...(now.ownerId ? { selectedId: now.ownerId } : {})}
            onSelect={(id) => {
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
        actions={() =>
          // Refused for want of the right: there is nothing to try.
          isApiError(error) && error.status === 403 ? (
            <Button key="close" variant="secondary" autoFocus onPress={close}>
              {t('owner.close')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onPress={() => setStep('pick')}>
                {t('owner.confirm.back')}
              </Button>
              <Button isPending={busy} pendingLabel={t('owner.changing')} onPress={() => void confirm()}>
                {t('owner.confirm.button')}
              </Button>
            </>
          )
        }
      >
        <p>
          {keepEffective
            ? t('owner.confirm.textKeep', { name, owner: picked?.name ?? '' })
            : t('owner.confirm.text', { name, owner: picked?.name ?? '' })}
        </p>
        {now.ownerId && now.ownerId !== picked?.id ? (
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
