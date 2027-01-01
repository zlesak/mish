import { changeQuizOwner, getQuiz, type QuickQuiz } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { isNotTeacher, useOwnerChange } from '@mish/remote-kit/owner-change';
import { OwnerDialog } from '@mish/remote-kit/owner-dialog';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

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
  const { picked } = flow;
  if (!isAdmin) return null;

  const name = quiz.name ?? t('common.unnamed');

  return (
    <OwnerDialog
      flow={flow}
      variant="quiet"
      problemText={problemText}
      errorText={(error) => (isNotTeacher(error) ? t('detail.owner.notTeacher') : problemText(error))}
      onConfirm={() => void flow.confirm(null)}
      texts={{
        button: t('detail.owner.button'),
        title: t('detail.owner.title', { name }),
        close: t('detail.owner.close'),
        search: t('detail.owner.search'),
        cancel: t('detail.owner.cancel'),
        pick: t('detail.owner.pick'),
        list: t('detail.owner.list'),
        count: (count) => t('detail.owner.count', { count }),
        loading: t('detail.owner.loading'),
        error: t('detail.owner.error'),
        empty: { title: t('detail.owner.empty.title'), description: t('detail.owner.empty.text') },
        hint: t('detail.owner.hint'),
        confirmTitle: t('detail.owner.confirm.title'),
        back: t('detail.owner.confirm.back'),
        changing: t('detail.owner.changing'),
        confirm: t('detail.owner.confirm.button'),
      }}
    >
      <p>{t('detail.owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
    </OwnerDialog>
  );
}
