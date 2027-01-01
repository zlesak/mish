// What a save sends about the model besides its files, and how that is compared with what the server holds.
import type { Model, ModelInput, ModelOrientation, ModelPictureInput } from '@mish/api-client/models';
import { sameOrientation } from './OrientationField';

/** The origin of the work (MOD-052) as typed: '' = not said. */
export interface OriginValues {
  author: string;
  source: string;
  license: string;
}

export const originValues = (origin: Model['origin']): OriginValues => ({
  author: origin?.author ?? '',
  source: origin?.source ?? '',
  license: origin?.license ?? '',
});

/** As the server stores it: trimmed, empty = null, nothing said = null. */
const originOf = ({ author, source, license }: OriginValues) => {
  const said = { author: author.trim() || null, source: source.trim() || null, license: license.trim() || null };
  return said.author || said.source || said.license ? said : null;
};

const sameOrigin = (a: Model['origin'], b: Model['origin']) =>
  (a?.author ?? null) === (b?.author ?? null) &&
  (a?.source ?? null) === (b?.source ?? null) &&
  (a?.license ?? null) === (b?.license ?? null);

/** The fields of the form, as typed. */
export interface DetailFields {
  name: string;
  description: string;
  orientation: ModelOrientation | null;
  origin: OriginValues;
}

export type ModelDetails = Pick<ModelInput, 'name' | 'studentDescription' | 'orientation' | 'origin'>;

/** `model` = what the server holds: an origin is sent when one is said, or to delete the one it has (MOD-052). */
export const detailsOf = ({ name, description, orientation, origin }: DetailFields, model?: Model) => {
  const said = originOf(origin);
  return {
    name: name.trim(),
    studentDescription: description.trim() === '' ? null : description.trim(),
    orientation,
    ...(said || model?.origin ? { origin: said } : {}),
  } satisfies ModelDetails;
};

/** The author changed a field of the form from what `model` holds (nothing, for a new model). */
export const detailsChanged = ({ name, description, orientation, origin }: DetailFields, model: Model | undefined) =>
  name.trim() !== (model?.name ?? '').trim() ||
  description.trim() !== (model?.studentDescription ?? '').trim() ||
  !sameOrientation(orientation, model?.orientation ?? null) ||
  !sameOrigin(originOf(origin), model?.origin ?? null);

/** The stored model holds what a save sent. */
export const holdsDetails = (found: Model, sent: ReturnType<typeof detailsOf>) =>
  found.name === sent.name &&
  (found.studentDescription ?? null) === sent.studentDescription &&
  sameOrientation(found.orientation ?? null, sent.orientation) &&
  sameOrigin(found.origin, sent.origin);

/** The stored model has the picture a save without files sent. */
export const holdsPicture = (found: Model, sent: ModelPictureInput | undefined) =>
  !sent || found.pictureId === sent.pictureId;
