import { isApiError, isUnanswered } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';

/** The messages of a save that no notice of the form can carry: it succeeded, or the form was left meanwhile. */
export function useSaveToasts(name: string, isOpen: () => boolean) {
  const { t } = useTranslation('models');

  /** #584: the form was left and the save did not end well; nothing on screen shows it any more. */
  const toastLeft = (title: string) => showToast({ tone: 'warning', title, description: name.trim() });

  return {
    toastLeft,
    warnNotSaved: (error: unknown) =>
      toastLeft(
        isApiError(error) && error.code === 'VERSION_CONFLICT'
          ? t('form.left.saveConflict')
          : isUnanswered(error)
            ? t('form.left.saveUnknown')
            : t('form.left.notSaved'),
      ),
    /** #574: the form was left, the model is on the server and its publishing did not end well: only this says so. */
    warnLeft: (error: unknown) =>
      showToast({
        tone: 'warning',
        // "Publishing failed" only after a refusal; without an answer the publish may have happened.
        title:
          isApiError(error) && error.code === 'VERSION_CONFLICT'
            ? t('form.publishConflict.title')
            : isUnanswered(error)
              ? t('form.saved')
              : t('form.publishFailed.title'),
        description: name.trim(),
      }),
    /** #574: a success that arrives after the form was left names the model. */
    successToast: (title: string) =>
      showToast({ tone: 'success', title, ...(isOpen() ? null : { description: name.trim() }) }),
  };
}
