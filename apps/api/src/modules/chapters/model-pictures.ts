// MOD-041: the picture of a chapter in the lists is the one of its main model.
import type { Principal } from '@mish/service-kit';
import type { ModelsPublicApi } from '../models';
import type { QuickChapterView } from './chapter';

/** The views of one page with `mainModelPictureId`: one question to `models`, which decides what the caller may see. */
export async function withModelPictures<T extends QuickChapterView>(
  models: ModelsPublicApi,
  principal: Principal,
  views: readonly T[],
): Promise<T[]> {
  if (views.length === 0) return [];
  const pictures = await models.getPictureIds(principal, [...new Set(views.map((view) => view.mainModelId))]);
  return views.map((view) => ({ ...view, mainModelPictureId: pictures.get(view.mainModelId) ?? null }));
}
