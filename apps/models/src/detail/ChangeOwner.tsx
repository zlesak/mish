import { isApiError } from '@mish/api-client';
import { changeModelOwner, getModel, type Model } from '@mish/api-client/models';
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
 * previous owner keeps reading the model (R35) but can no longer edit it.
 */
export function ChangeOwner({ model, isAdmin, onChanged }: { model: Model; isAdmin: boolean; onChanged: () => void }) {
  const { t } = useTranslation('models');
  const partialNote = usePartialNote();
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
  const { step, now, picked, busy, error, unsure, users, loading, offline, close } = flow;
  if (!isAdmin) return null;

  const name = model.name ?? t('common.unnamed');

  // Why there is no list: said by the live region and shown in the list's place.
  const missing = loading
    ? { title: t('owner.loading') }
    : offline
      ? { title: t('owner.error'), description: t('common:noConnection') }
      : users.isError
        ? { title: t('owner.error'), description: problemText(users.error) }
        : undefined;

  return (
    <>
      <Button variant="secondary" data-opens="owner" onPress={flow.open}>
        {t('owner.button')}
      </Button>
      {step === 'pick' ? (
        <LazySection onClose={flow.dismissPicker} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && flow.dismissPicker()}
            title={t('owner.title', { name })}
            closeLabel={t('common.close')}
            searchLabel={t('owner.search')}
            items={flow.items}
            {...(now.ownerId ? { selectedId: now.ownerId } : {})}
            onSelect={flow.choose}
            onSearchChange={flow.searchFor}
            cancelLabel={t('common.cancel')}
            confirmLabel={t('owner.pick')}
            listLabel={t('owner.list')}
            resultCount={(count) =>
              // A list kept after a failed reread is still counted.
              count || !missing ? t('owner.count', { count }) : Object.values(missing).join('. ')
            }
            // "Vybrat" only for a choice whose name is known: the present owner may be on a page that is not there.
            canSelect={flow.isNamed}
            note={partialNote('teachers', flow.teachersRead)}
            empty={missing ?? { title: t('owner.empty.title'), description: t('owner.empty.text') }}
            hint={t('owner.hint')}
          />
        </LazySection>
      ) : null}
      <LazyDialog
        isOpen={step === 'confirm'}
        onOpenChange={(open) => !open && close()}
        role="alertdialog"
        title={t('owner.confirm.title')}
        closeLabel={t('common.close')}
        actions={() =>
          // Refused for want of the right: there is nothing to try.
          isApiError(error) && error.status === 403 ? (
            <Button key="close" variant="secondary" autoFocus onPress={close}>
              {t('common.close')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onPress={flow.back}>
                {t('owner.confirm.back')}
              </Button>
              <Button isPending={busy} pendingLabel={t('owner.changing')} onPress={() => void flow.confirm(null)}>
                {t('owner.confirm.button')}
              </Button>
            </>
          )
        }
      >
        <p>{t('owner.confirm.text', { name, owner: picked?.name ?? '' })}</p>
        {unsure ? <p role="alert">{unsure}</p> : null}
        {error ? <p role="alert">{isNotTeacher(error) ? t('owner.notTeacher') : problemText(error)}</p> : null}
      </LazyDialog>
    </>
  );
}
