import { changeGroupOwner, getGroup, type Group } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { isNotTeacher, useOwnerChange } from '@mish/remote-kit/owner-change';
import { OwnerDialog } from '@mish/remote-kit/owner-dialog';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

/**
 * "Změnit vlastníka" (CRS-043, admin only; the API refuses others anyway): pick a teacher who has signed in at least
 * once, confirm, done. Members, the join code and the grants of the group stay.
 */
export function ChangeOwner({ group, onChanged }: { group: Group; onChanged: () => void }) {
  const { t } = useTranslation('groups');
  const problemText = useProblemText();
  const flow = useOwnerChange<Group>({
    object: group,
    isAdmin: true,
    read: (id) => getGroup(id),
    send: (id, { ownerId, version }) => changeGroupOwner(id, { ownerId, version }),
    onDone: ({ name: owner }) => {
      showToast({ tone: 'success', title: t('detail.owner.done', { name: group.name, owner }) });
      onChanged();
    },
    onStale: onChanged,
    staleOnUnreadConflict: true,
    texts: {
      offline: t('left.offline'),
      unknown: `${t('detail.owner.unknown')}. ${t('left.checkState')}`,
      conflict: t('detail.owner.conflict'),
      earlier: (owner) => t('detail.owner.earlier', { owner }),
    },
  });
  const { picked } = flow;
  const name = group.name ?? '';

  return (
    <OwnerDialog
      flow={flow}
      variant="secondary"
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
