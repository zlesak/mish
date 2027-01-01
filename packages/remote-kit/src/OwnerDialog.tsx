import type { ReactNode } from 'react';
import { isApiError } from '@mish/api-client';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog, LazySection, lazyRetry } from '@mish/ui/notification';
import type { useOwnerChange } from './useOwnerChange';

// The picker (React Aria list box and dialog) loads when an administrator first opens it, never with the page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

type Flow = Omit<ReturnType<typeof useOwnerChange<{ ownerId?: string | null }, unknown>>, 'confirm'>;

/** The words of one area's "Změnit vlastníka", from its own catalogue. */
export interface OwnerDialogTexts {
  button: string;
  title: string;
  /** Of both dialogs, and of the only button after a refusal for want of the right. */
  close: string;
  search: string;
  cancel: string;
  pick: string;
  list: string;
  count: (count: number) => string;
  loading: string;
  error: string;
  empty: { title: string; description: string };
  hint: string;
  confirmTitle: string;
  back: string;
  changing: string;
  confirm: string;
}

/**
 * The button, the picker of a teacher and the confirmation of "Změnit vlastníka" (#113, #1012), over `useOwnerChange`.
 * What the area says and adds of its own comes from outside.
 */
export function OwnerDialog({
  flow,
  texts,
  variant,
  problemText,
  errorText,
  onPick = flow.choose,
  onConfirm,
  children,
}: {
  flow: Flow;
  texts: OwnerDialogTexts;
  /** Of the button that opens it. */
  variant: 'quiet' | 'secondary';
  problemText: (error: unknown) => string;
  /** What is said about a refused change. */
  errorText: (error: unknown) => string;
  onPick?: (ownerId: string) => void;
  onConfirm: () => void;
  /** What the confirmation says before the outcome. */
  children: ReactNode;
}) {
  const { t } = useTranslation('common');
  const partialNote = usePartialNote();
  const { step, now, busy, error, unsure, users, loading, offline, close } = flow;

  // Why there is no list: said by the live region and shown in the list's place.
  const missing = loading
    ? { title: texts.loading }
    : offline
      ? { title: texts.error, description: t('common:noConnection') }
      : users.isError
        ? { title: texts.error, description: problemText(users.error) }
        : undefined;

  return (
    <>
      <Button variant={variant} data-opens="owner" onPress={flow.open}>
        {texts.button}
      </Button>
      {step === 'pick' ? (
        <LazySection onClose={flow.dismissPicker} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && flow.dismissPicker()}
            title={texts.title}
            closeLabel={texts.close}
            searchLabel={texts.search}
            items={flow.items}
            {...(now.ownerId ? { selectedId: now.ownerId } : {})}
            onSelect={onPick}
            onSearchChange={flow.searchFor}
            cancelLabel={texts.cancel}
            confirmLabel={texts.pick}
            listLabel={texts.list}
            resultCount={(count) =>
              // A list kept after a failed reread is still counted.
              count || !missing ? texts.count(count) : Object.values(missing).join('. ')
            }
            // "Vybrat" only for a choice whose name is known: the present owner may be on a page that is not there.
            canSelect={flow.isNamed}
            note={partialNote('teachers', flow.teachersRead)}
            empty={missing ?? texts.empty}
            hint={texts.hint}
          />
        </LazySection>
      ) : null}
      <LazyDialog
        isOpen={step === 'confirm'}
        onOpenChange={(open) => !open && close()}
        role="alertdialog"
        title={texts.confirmTitle}
        closeLabel={texts.close}
        actions={() =>
          // Refused for want of the right: there is nothing to try.
          isApiError(error) && error.status === 403 ? (
            <Button key="close" variant="secondary" autoFocus onPress={close}>
              {texts.close}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onPress={flow.back}>
                {texts.back}
              </Button>
              <Button isPending={busy} pendingLabel={texts.changing} onPress={onConfirm}>
                {texts.confirm}
              </Button>
            </>
          )
        }
      >
        {children}
        {unsure ? <p role="alert">{unsure}</p> : null}
        {error ? <p role="alert">{errorText(error)}</p> : null}
      </LazyDialog>
    </>
  );
}
