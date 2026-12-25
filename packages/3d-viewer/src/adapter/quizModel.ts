import type { QuizArea } from '../react/areas';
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

/** `ViewerModelInput` of a quiz: its areas have no name to show. */
export type QuizViewerInput = Omit<ViewerModelInput, 'areas'> & { areas: QuizArea[] };

/**
 * Attempt model + letters of a texture question → what `ModelViewer` needs in the quiz mode (`mode="quiz"`). The
 * result has no name at all: `areas` carry only the letter and the colour, and `name` is `null`. The model is `null`
 * when the snapshot has no model file. Only the question's own
 * texture is loaded (#251): as the main texture, so the first frame shows it, and as the other texture with the area
 * colours; the host shows it (`activeTextureId` = its id) and the viewer draws the highlights on it.
 */
export function fromQuizModel(
  attemptModel: AttemptModelInput | null | undefined,
  question: QuizTextureInput,
  { fileUrl = defaultFileUrl }: FromModelDetailOptions = {},
): QuizViewerInput | null {
  if (!attemptModel?.modelId || !attemptModel.fileId) return null;
  const { modelId } = attemptModel;

  // #251: only the question's texture, as the old app loaded it – the main texture (first frame, no switch) and the
  // other texture (mask for highlights and clicks) at once. The primary texture is never downloaded in a quiz.
  const own = attemptModel.textures.find(
    (texture) => texture.textureId === question.textureId && texture.textureFileId,
  );
  const url = own ? fileUrl(modelId, own.textureFileId) : null;
  const mainTextureUrl = url;
  const textures: ViewerTexture[] = url ? [{ id: question.textureId, url }] : [];

  const areas: QuizArea[] = question.letters.map(({ letter, color }) => ({
    textureId: question.textureId,
    color,
    letter,
    quizArea: true,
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
