// The model of a texture question (#41, R50, R51) and of its result (#40): its own chunk, so @mish/3d-viewer and three
// (MF singletons, the scene budget) download only when such a question is on screen. The viewer gets the attempt's
// files and the letters only (`fromQuizModel`: no CSV, no names), in letters mode, so nothing but a letter can show.
// Its own area list stays hidden: the player's radios and the result's text are the one control and the one answer.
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
  // #251: the adapter loads only the question's texture (it carries the area colours); it is shown from the first
  // frame and the highlights are drawn on it, so the model never switches to another texture.
  const isOther = input?.model.textures?.some((t) => t.id === textureId) ?? false;
  return (
    <ModelViewer
      models={input ? [input.model] : []}
      activeModelId={input?.model.id ?? null}
      activeTextureId={isOther ? textureId : null}
      areas={areas}
      areaLabels="letters"
      highlightOn="shown"
      // The page has its own letter radios (the keyboard alternative, #41) and the result names both letters in
      // words, so the viewer's own area list would be a second control of the same choice (M3-9 follow-up).
      areaList="hidden"
      highlightedArea={highlighted}
      onAreaSelect={(area: ViewerArea | null) => {
        if (area?.letter && onSelectLetter) onSelectLetter(area.letter);
      }}
      {...(correct ? { correctArea: { textureId: correct.textureId, color: correct.color } } : {})}
      getToken={getAccessToken}
    />
  );
}
