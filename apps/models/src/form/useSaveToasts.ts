import { isApiError, isUnanswered } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { toastSaved, warnLeft, warnLeftSave } from '@mish/remote-kit/save';

/** The messages of a save that no notice of the form can carry: it succeeded, or the form was left meanwhile. */
export function useSaveToasts(name: string, isOpen: () => boolean) {
  const { t } = useTranslation('models');

  /** #584: the form was left and the save did not end well; nothing on screen shows it any more. */
  const toastLeft = (title: string) => warnLeft(title, name.trim());

  return {
    toastLeft,
    /** `sent` = the write itself left the browser. */
    warnNotSaved: (error: unknown, sent: boolean) =>
      warnLeftSave(
        error,
        sent,
        {
          notSaved: t('form.left.notSaved'),
          saveUnknown: t('form.left.saveUnknown'),
          saveConflict: t('form.left.saveConflict'),
        },
        name.trim(),
      ),
    /** #574: the form was left, the model is on the server and its publishing did not end well: only this says so. */
    warnPublishLeft: (error: unknown) =>
      toastLeft(
        // "Publishing failed" only after a refusal; without an answer the publish may have happened.
        isApiError(error) && error.code === 'VERSION_CONFLICT'
          ? t('form.publishConflict.title')
          : isUnanswered(error)
            ? t('form.saved')
            : t('form.publishFailed.title'),
      ),
    /** #574: a success that arrives after the form was left names the model. */
    successToast: (title: string) => toastSaved(title, isOpen(), name.trim()),
  };
}
