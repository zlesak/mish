// The model of a texture question (#41, R50, R51) and of its result (#40): its own chunk, so @mish/3d-viewer and three
// (MF singletons, the scene budget) download only when such a question is on screen. The viewer gets the attempt's
// files and the letters only (`fromQuizModel`: no CSV, no names), in the quiz mode, so nothing but a letter can show.
// It has no area list of its own: the player's radios and the result's text are the one control and the one answer.
import type { ReactNode } from 'react';
import { getAccessToken } from '@mish/auth';
import { fromQuizModel, ModelViewer, type AreaPick, type QuizArea } from '@mish/3d-viewer';
import { useLearningCollector } from '@mish/learning';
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
  /**
   * The model is not there any more (unpublished or deleted: its file answers 404 / 410). The host shows that in words
   * instead of the scene (#777). A load that only failed is not reported: the viewer keeps it, with its own retry.
   */
  onUnavailable?: () => void;
  /** The letters while the viewer is in full screen, where the rest of the page is out of reach (#613). */
  fullscreenContent?: ReactNode;
  onFullscreenChange?: (active: boolean) => void;
  /** The quiz of the running attempt: a click on the model goes to T2 as an `area-select` in it (AN-7, R81). */
  quizId?: string;
}

export default function TextureScene({
  model,
  textureId,
  letters,
  selectedLetter,
  onSelectLetter,
  correctLetter,
  onUnavailable,
  fullscreenContent,
  onFullscreenChange,
  quizId,
}: TextureSceneProps) {
  const learning = useLearningCollector();
  const input = fromQuizModel(model, { textureId, letters });
  const areas = input?.areas ?? [];
  const highlighted = areas.find((a) => a.letter === selectedLetter) ?? null;
  const correct = correctLetter ? areas.find((a) => a.letter === correctLetter) : undefined;
  // #251: the adapter loads only the question's texture (it carries the area colours); it is shown from the first
  // frame and the highlights are drawn on it, so the model never switches to another texture.
  const isOther = input?.model.textures?.some((t) => t.id === textureId) ?? false;
  return (
    <ModelViewer
      mode="quiz"
      models={input ? [input.model] : []}
      activeModelId={input?.model.id ?? null}
      activeTextureId={isOther ? textureId : null}
      areas={areas}
      highlightedArea={highlighted}
      onAreaSelect={(area: QuizArea | null, pick?: AreaPick) => {
        if (area?.letter && onSelectLetter) onSelectLetter(area.letter);
        // T2 (R81): where on the texture the student clicked, only while answering (not a result) and only a click
        // on the model itself (a pick with UV), never the letter radios. The server keeps it only during the attempt.
        if (learning && onSelectLetter && quizId && pick?.uv && pick.textureId !== null)
          learning.push({
            kind: 'area-select',
            modelId: model.modelId,
            textureId: pick.textureId,
            uv: pick.uv,
            context: 'quiz',
            quizId,
          });
      }}
      {...(correct ? { correctArea: { textureId: correct.textureId, color: correct.color } } : {})}
      {...(onUnavailable ? { onUnavailable } : {})}
      fullscreenContent={fullscreenContent}
      {...(onFullscreenChange ? { onFullscreenChange } : {})}
      getToken={getAccessToken}
    />
  );
}
