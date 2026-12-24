import { isApiError } from '@mish/api-client';
import { changeQuizOwner, getQuiz, type QuickQuiz } from '@mish/api-client/quizzes';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { isNotTeacher, useOwnerChange } from '@mish/remote-kit/owner-change';
import { Button } from '@mish/ui/button';
import { showToast } from '@mish/ui/toast';
import { LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { useProblemText } from '../common/problem';

// The picker (React Aria list box and dialog) loads when an administrator first opens it, never with the page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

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
  const partialNote = usePartialNote();
  const problemText = useProblemText();
  const flow = useOwnerChange<QuickQuiz>({
    object: quiz,
    isAdmin,
    read: (id) => getQuiz(id),
    send: (id, { ownerId, version }) => changeQuizOwner(id, { ownerId, version }),
    onDone: ({ name: owner }) => {
      showToast({ tone: 'success', title: t('detail.owner.done', { name, owner }) });
      onChanged();
    },
    onStale: onChanged,
    // The detail loads what there is now, also the version for a next try.
    staleOnUnreadConflict: true,
    texts: {
      offline: t('detail.owner.offline'),
      unknown: `${t('detail.owner.unknown')}. ${t('detail.teacher.checkState')}`,
      conflict: t('detail.owner.conflict'),
      earlier: (owner) => t('detail.owner.earlier', { owner }),
    },
  });
  const { step, now, picked, busy, error, unsure, users, loading, offline, close } = flow;
  if (!isAdmin) return null;

  const name = quiz.name ?? t('common.unnamed');

  // Why there is no list: said by the live region and shown in the list's place.
  const missing = loading
    ? { title: t('detail.owner.loading') }
    : offline
      ? { title: t('detail.owner.error'), description: t('common:noConnection') }
      : users.isError
        ? { title: t('detail.owner.error'), description: problemText(users.error) }
        : undefined;

  return (
    <>
      <Button variant="secondary" data-opens="owner" onPress={flow.open}>
        {t('detail.owner.button')}
      </Button>
      {step === 'pick' ? (
        <LazySection onClose={flow.dismissPicker} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && flow.dismissPicker()}
            title={t('detail.owner.title', { name })}
            closeLabel={t('detail.owner.close')}
            searchLabel={t('detail.owner.search')}
            items={flow.items}
            {...(now.ownerId ? { selectedId: now.ownerId } : {})}
            onSelect={flow.choose}
            onSearchChange={flow.searchFor}
            cancelLabel={t('detail.owner.cancel')}
            confirmLabel={t('detail.owner.pick')}
            listLabel={t('detail.owner.list')}
            resultCount={(count) =>
              // A list kept after a failed reread is still counted.
              count || !missing ? t('detail.owner.count', { count }) : Object.values(missing).join('. ')
            }
            // "Vybrat" only for a choice whose name is known: the present owner may be on a page that is not there.
            canSelect={flow.isNamed}
            note={partialNote('teachers', flow.teachersRead)}
            empty={missing ?? { title: t('detail.owner.empty.title'), description: t('detail.owner.empty.text') }}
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
        actions={() =>
          // Refused for want of the right: there is nothing to try.
          isApiError(error) && error.status === 403 ? (
            <Button key="close" variant="secondary" autoFocus onPress={close}>
              {t('detail.owner.close')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onPress={flow.back}>
                {t('detail.owner.confirm.back')}
              </Button>
              <Button
                isPending={busy}
                pendingLabel={t('detail.owner.changing')}
                onPress={() => void flow.confirm(null)}
              >
                {t('detail.owner.confirm.button')}
              </Button>
            </>
          )
        }
      >
        <p>{t('detail.owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
        {unsure ? <p role="alert">{unsure}</p> : null}
        {error ? <p role="alert">{isNotTeacher(error) ? t('detail.owner.notTeacher') : problemText(error)}</p> : null}
      </LazyDialog>
    </>
  );
}
