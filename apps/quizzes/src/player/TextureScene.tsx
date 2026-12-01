// The model of a texture question (#41, R50, R51) and of its result (#40): its own chunk, so @mish/3d-viewer and three
// (MF singletons, the scene budget) download only when such a question is on screen. The viewer gets the attempt's
// files and the letters only (`fromQuizModel`: no CSV, no names), in letters mode, so nothing but a letter can show.
import { getAccessToken } from '@mish/auth';
import { fromQuizModel, ModelViewer, type ViewerArea } from '@mish/3d-viewer';
import type { AttemptModel, TextureClickAttemptQuestionLettersItem } from '@mish/api-client/assessment';

export interface TextureSceneProps {
  model: AttemptModel;
  textureId: string;
  letters: readonly TextureClickAttemptQuestionLettersItem[];
  /** The letter shown as selected (the student's answer). */
  selectedLetter: string | null;
  /** Clicking an area on the model picks its letter; absent = read-only (a result). */
  onSelectLetter?: (letter: string) => void;
  /** The correct letter of a result, only when the API sent the answer (R47): outlined on the model. */
  correctLetter?: string | null;
}

export default function TextureScene({
  model,
  textureId,
  letters,
  selectedLetter,
  onSelectLetter,
  correctLetter,
}: TextureSceneProps) {
  const input = fromQuizModel(model, { textureId, letters });
  const areas = input?.areas ?? [];
  const highlighted = areas.find((a) => a.letter === selectedLetter) ?? null;
  const correct = correctLetter ? areas.find((a) => a.letter === correctLetter) : undefined;
  // The question's texture is an other texture of the model (it carries the area colours); the main one is `null`.
  const isOther = input?.model.textures?.some((t) => t.id === textureId) ?? false;
  return (
    <ModelViewer
      models={input ? [input.model] : []}
      activeModelId={input?.model.id ?? null}
      activeTextureId={isOther ? textureId : null}
      areas={areas}
      areaLabels="letters"
      highlightedArea={highlighted}
      onAreaSelect={(area: ViewerArea | null) => {
        if (area?.letter && onSelectLetter) onSelectLetter(area.letter);
      }}
      {...(correct ? { correctArea: { textureId: correct.textureId, color: correct.color } } : {})}
      getToken={getAccessToken}
    />
  );
}
