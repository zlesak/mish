// What a model's form holds that the server does not.
import type { Model } from '@mish/api-client/models';
import { detailsChanged, type DetailFields } from './details';
import { sameAsStored, type buildTree } from './files';
import type { useUploads } from './useUploads';

export function formChanges(
  model: Model | undefined,
  filesUnknown: boolean,
  form: {
    fields: DetailFields;
    uploads: Pick<ReturnType<typeof useUploads>, 'entries' | 'picked'>;
    built: ReturnType<typeof buildTree>['tree'];
    /** Files of the form that are not (yet) part of the tree. */
    unplaced: readonly unknown[];
    pictureDirty: boolean;
  },
) {
  const { fields, uploads, built, unplaced, pictureDirty } = form;
  const { entries, picked } = uploads;
  /** The files differ from the stored tree (#244): only then the save replaces files (MOD-008, MOD-019 preview). */
  const filesChanged = model ? filesUnknown || !sameAsStored(built, model.model) : entries.length > 0;
  const dirtyFields = filesChanged || picked.length > 0 || detailsChanged(fields, model);
  const dirtyForm = dirtyFields || pictureDirty;
  // #525: also a file that is not (yet) part of the tree, so that "everything is saved" is not said about it.
  const allSaved = !dirtyForm && unplaced.length === 0 && entries.every((e) => e.status === 'clean');
  return { filesChanged, dirtyFields, dirtyForm, allSaved };
}
