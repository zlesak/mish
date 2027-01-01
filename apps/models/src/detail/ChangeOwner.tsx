import { changeModelOwner, getModel, type Model } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { isNotTeacher, useOwnerChange } from '@mish/remote-kit/owner-change';
import { OwnerDialog } from '@mish/remote-kit/owner-dialog';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

/**
 * "Změnit vlastníka" (#113, admin only: the button does not exist for anyone else, and the API refuses them anyway):
 * pick a teacher who has signed in at least once (`listUsers`, R32), confirm, done. Only `ownerId` changes (D6); the
 * previous owner keeps reading the model (R35) but can no longer edit it.
 */
export function ChangeOwner({ model, isAdmin, onChanged }: { model: Model; isAdmin: boolean; onChanged: () => void }) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const flow = useOwnerChange<Model>({
    object: model,
    isAdmin,
    read: (id) => getModel(id),
    send: (id, { ownerId, version }) => changeModelOwner(id, { ownerId, version }),
    onDone: ({ name: owner }) => {
      showToast({ tone: 'success', title: t('owner.done', { name, owner }) });
      onChanged();
    },
    onStale: onChanged,
    texts: {
      offline: t('owner.offline'),
      unknown: `${t('owner.unknown')}. ${t('detail.checkState')}`,
      conflict: t('owner.conflict'),
      earlier: (owner) => t('owner.earlier', { owner }),
    },
  });
  const { picked } = flow;
  if (!isAdmin) return null;

  const name = model.name ?? t('common.unnamed');

  return (
    <OwnerDialog
      flow={flow}
      variant="quiet"
      problemText={problemText}
      errorText={(error) => (isNotTeacher(error) ? t('owner.notTeacher') : problemText(error))}
      onConfirm={() => void flow.confirm(null)}
      texts={{
        button: t('owner.button'),
        title: t('owner.title', { name }),
        close: t('common.close'),
        search: t('owner.search'),
        cancel: t('common.cancel'),
        pick: t('owner.pick'),
        list: t('owner.list'),
        count: (count) => t('owner.count', { count }),
        loading: t('owner.loading'),
        error: t('owner.error'),
        empty: { title: t('owner.empty.title'), description: t('owner.empty.text') },
        hint: t('owner.hint'),
        confirmTitle: t('owner.confirm.title'),
        back: t('owner.confirm.back'),
        changing: t('owner.changing'),
        confirm: t('owner.confirm.button'),
      }}
    >
      <p>{t('owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
    </OwnerDialog>
  );
}
