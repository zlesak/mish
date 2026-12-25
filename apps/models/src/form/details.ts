// What a save sends about the model besides its files, and how that is compared with what the server holds.
import type { Model, ModelInput, ModelOrientation, ModelPictureInput } from '@mish/api-client/models';
import { sameOrientation } from './OrientationField';

/** The fields of the form, as typed. */
export interface DetailFields {
  name: string;
  description: string;
  orientation: ModelOrientation | null;
}

export type ModelDetails = Pick<ModelInput, 'name' | 'studentDescription' | 'orientation'>;

export const detailsOf = ({ name, description, orientation }: DetailFields) =>
  ({
    name: name.trim(),
    studentDescription: description.trim() === '' ? null : description.trim(),
    orientation,
  }) satisfies ModelDetails;

/** The author changed a field of the form from what `model` holds (nothing, for a new model). */
export const detailsChanged = ({ name, description, orientation }: DetailFields, model: Model | undefined) =>
  name.trim() !== (model?.name ?? '').trim() ||
  description.trim() !== (model?.studentDescription ?? '').trim() ||
  !sameOrientation(orientation, model?.orientation ?? null);

/** The stored model holds what a save sent. */
export const holdsDetails = (found: Model, sent: ReturnType<typeof detailsOf>) =>
  found.name === sent.name &&
  (found.studentDescription ?? null) === sent.studentDescription &&
  sameOrientation(found.orientation ?? null, sent.orientation);

/** The stored model has the picture a save without files sent. */
export const holdsPicture = (found: Model, sent: ModelPictureInput | undefined) =>
  !sent || found.pictureId === sent.pictureId;
