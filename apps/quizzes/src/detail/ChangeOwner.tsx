import { useEffect, useRef, useState } from 'react';
import { failureOutcome, isApiError, MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { changeQuizOwner, getQuiz, type QuickQuiz } from '@mish/api-client/quizzes';
import { useListUsers } from '@mish/api-client/users';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { showToast } from '@mish/ui/toast';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { useProblemText } from '../common/problem';

// The picker (React Aria list box and dialog) loads when an administrator first opens it, never with the page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

type Step = null | 'pick' | 'confirm';

/** The 422 of an owner who is not a known teacher (`errors[].code`, common.yaml OwnerChange). */
export const isNotTeacher = (error: unknown): boolean =>
  isApiError(error) && error.status === 422 && !!error.errors?.some((e) => e.code === 'OWNER_NOT_TEACHER');

/**
 * "Změnit vlastníka" (#113, admin only: the button does not exist for anyone else, and the API refuses them anyway):
 * pick a teacher who has signed in at least once (`listUsers`, R32), confirm, done. Only `ownerId` changes (D6); the
 * previous owner keeps reading the quiz (R49 Q10) but can no longer edit it or see its key.
 */
export function ChangeOwner({
  quiz,
  isAdmin,
  onChanged,
}: {
  quiz: QuickQuiz;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('quizzes');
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
  const lostRef = useRef<{ ownerId: string; version: number }>(undefined);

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

  const name = quiz.name ?? t('common.unnamed');
  const items = (users.data?.elements ?? []).map((user) => ({ id: user.id, label: user.name }));
  const close = () => {
    setStep(null);
    setPicked(null);
    setError(null);
    setUnsure('');
  };
  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    setUnsure('');
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) {
      setBusy(false);
      return setUnsure(t('detail.owner.offline'));
    }
    // The page shows another version than the lost try was read in: that try is over.
    if (lostRef.current && lostRef.current.version !== (quiz.version ?? 1)) lostRef.current = undefined;
    const done = () => {
      lostRef.current = undefined;
      showToast({ tone: 'success', title: t('detail.owner.done', { name, owner: picked.name }) });
      close();
      onChanged();
    };
    const asked = { ownerId: picked.id, version: quiz.version ?? 1 };
    // Read back: the owner chosen, one version on; undefined = it cannot be read.
    const stored = async (lost: typeof asked) => {
      const found = await getQuiz(quiz.id ?? '').catch(() => undefined);
      return found && found.ownerId === lost.ownerId && found.version === lost.version + 1;
    };
    try {
      await changeQuizOwner(quiz.id ?? '', { ownerId: picked.id, version: quiz.version ?? 1 });
      done();
    } catch (failure) {
      const unanswered = failureOutcome(failure) === 'unanswered';
      // A refusal of a later try may be of the version that the lost one has already moved.
      if (unanswered) lostRef.current = asked;
      const lost = lostRef.current;
      const found = lost && (await stored(lost));
      if (found) return done();
      // Without an answer, or a conflict that may be with the lost try itself and nothing can be read.
      if (unanswered || (lost && found === undefined && isApiError(failure) && failure.status === 409)) {
        setUnsure(`${t('detail.owner.unknown')}. ${t('detail.teacher.checkState')}`);
        // The detail loads what there is now, also the version for a next try.
        if (!unanswered) onChanged();
        return;
      }
      // Refused, and what is there is not what the lost try asked for: that try is over.
      if (found === false) lostRef.current = undefined;
      setError(failure);
      // Changed meanwhile (409): the problem text stays, and the detail loads the current quiz, so a second try sends
      // the new version – as publish and delete do (DEVCR-M3-7b NIT 6).
      if (isApiError(failure) && failure.status === 409) onChanged();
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
          setStep('pick');
        }}
      >
        {t('detail.owner.button')}
      </Button>
      {step === 'pick' ? (
        <LazySection onClose={() => setStep((current) => (current === 'pick' ? null : current))} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setStep((current) => (current === 'pick' ? null : current))}
            title={t('detail.owner.title', { name })}
            closeLabel={t('detail.owner.close')}
            searchLabel={t('detail.owner.search')}
            items={items}
            {...(quiz.ownerId ? { selectedId: quiz.ownerId } : {})}
            onSelect={(id) => {
              // Another person: the lost try is not what is asked any more.
              if (lostRef.current && lostRef.current.ownerId !== id) lostRef.current = undefined;
              const user = users.data?.elements.find((u) => u.id === id);
              setPicked({ id, name: user?.name ?? id });
              setUnsure('');
              setError(null);
              setStep('confirm');
            }}
            onSearchChange={setSearch}
            cancelLabel={t('detail.owner.cancel')}
            confirmLabel={t('detail.owner.pick')}
            listLabel={t('detail.owner.list')}
            resultCount={(count) => t('detail.owner.count', { count })}
            empty={{
              title: users.isError ? t('detail.owner.error') : t('detail.owner.empty.title'),
              description: users.isError ? problemText(users.error) : t('detail.owner.empty.text'),
            }}
            hint={t('detail.owner.hint')}
          />
        </LazySection>
      ) : null}
      <LazyDialog
        isOpen={step === 'confirm'}
        onOpenChange={(open) => !open && close()}
        role="alertdialog"
        title={t('detail.owner.confirm.title')}
        closeLabel={t('detail.owner.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => setStep('pick')}>
              {t('detail.owner.confirm.back')}
            </Button>
            <Button isPending={busy} pendingLabel={t('detail.owner.changing')} onPress={() => void confirm()}>
              {t('detail.owner.confirm.button')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
        {unsure ? <p role="alert">{unsure}</p> : null}
        {error ? <p role="alert">{isNotTeacher(error) ? t('detail.owner.notTeacher') : problemText(error)}</p> : null}
      </LazyDialog>
    </>
  );
}
