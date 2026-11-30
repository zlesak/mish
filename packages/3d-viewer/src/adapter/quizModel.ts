import type { ViewerArea } from '../react/areas';
import type { ViewerTexture } from '../scene/ViewerController';
import { defaultFileUrl, type FromModelDetailOptions, type ViewerModelInput } from './modelDetail';

/**
 * `AttemptModel` (docs/api/assessment.yaml, R43): the files of the model in a quiz attempt, taken from the quiz
 * snapshot – no CSV, no names of areas or textures. Structural, like `ModelDetailInput`.
 */
export interface AttemptModelInput {
  modelId: string;
  version: number;
  /** The model file (`downloadModelFile`). */
  fileId: string;
  textures: readonly { textureId: string; textureFileId: string; isPrimary: boolean }[];
}

/** One area of the question's texture as a student gets it: a letter and the colour used to select it (R50). */
export interface AttemptLetter {
  letter: string;
  color: string;
}

/** The texture question's own part of the attempt (`TextureClickAttemptQuestion`). */
export interface QuizTextureInput {
  /** The texture of the question that carries the area colours. */
  textureId: string;
  /** Already sorted by letter by the server; the order is kept. */
  letters: readonly AttemptLetter[];
}

/**
 * Attempt model + letters of a texture question → what `ModelViewer` needs in quiz mode (`areaLabels="letters"`). The
 * result has no name at all: `areas` carry only the letter (`label` = the letter too, so nothing else can be shown by
 * accident) and `name` is `null`. The model is `null` when the snapshot has no model file.
 */
export function fromQuizModel(
  attemptModel: AttemptModelInput | null | undefined,
  question: QuizTextureInput,
  { fileUrl = defaultFileUrl }: FromModelDetailOptions = {},
): ViewerModelInput | null {
  if (!attemptModel?.modelId || !attemptModel.fileId) return null;
  const { modelId } = attemptModel;

  const textures: ViewerTexture[] = [];
  let mainTextureUrl: string | null = null;
  for (const texture of attemptModel.textures) {
    if (!texture.textureFileId) continue;
    if (texture.isPrimary) {
      mainTextureUrl ??= fileUrl(modelId, texture.textureFileId);
    } else if (!textures.some((t) => t.id === texture.textureId)) {
      textures.push({ id: texture.textureId, url: fileUrl(modelId, texture.textureFileId) });
    }
  }

  const areas: ViewerArea[] = question.letters.map(({ letter, color }) => ({
    textureId: question.textureId,
    color,
    label: letter,
    letter,
  }));

  return {
    model: {
      id: modelId,
      url: fileUrl(modelId, attemptModel.fileId),
      version: attemptModel.version,
      mainTextureUrl,
      textures,
    },
    areas,
    name: null,
  };
}
