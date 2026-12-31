// One question of a result (#70, R45, R47): its outcome, points, the student's answer and – only when the API sent
// `correctAnswer` – the correct one. Everything comes from the item itself (the question snapshot of the attempt, matched
// by `questionId`, never by its text); the page derives nothing of the key (a texture's correct area is outlined only
// from `correctAnswer.letter`). The area the student chose is always named (`answerAreaName`), the correct one only with
// the key (`correctAnswer.areaName`); neither name is handed to the model (ASM-071). Plain text only (R42, S12).
import { useCallback, useId, useRef } from 'react';
import { useTranslation } from '@mish/i18n';
import { isEmptyAnswer } from '@mish/quiz-core';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { ScrollRegion } from '@mish/ui/scroll-region';
import type { CorrectAnswer, QuizItem, QuizResultItem, StudentAnswer } from '@mish/api-client/assessment';
import { useTypeLabel } from '../player/labels';
import { reachScrolled, SceneWait, useNoModel, useSceneBox } from '../player/sceneStage';
import { canDrawModels } from '../player/webgl';
import { GoneAnnouncement, GoneMessage, useModelGone } from '../player/modelGone';
import { loadTextureScene } from '../player/sceneCode';
import { useViewerFailed } from '../player/viewerFailed';
import styles from '../player/Player.module.css';

// The model only for a texture item on screen (R51): the same lazy chunk as in the player.
const TextureScene = lazyRetry(loadTextureScene);

const textOf = (items: readonly QuizItem[], itemId: string) => items.find((i) => i.itemId === itemId)?.text ?? '';

function useAnswerText() {
  const { t } = useTranslation('quiz-player');
  /** One line of an answer (student's or correct) for the types that fit on a line. */
  return (item: QuizResultItem, answer: StudentAnswer | CorrectAnswer | null | undefined): string => {
    if (!answer) return t('result.noAnswer');
    const q = item.question;
    switch (answer.type) {
      case 'SINGLE_CHOICE':
        return q.type === 'SINGLE_CHOICE' ? textOf(q.options, answer.itemId) : '';
      case 'MULTIPLE_CHOICE':
        if (q.type !== 'MULTIPLE_CHOICE') return '';
        return answer.itemIds.length === 0
          ? t('result.nothingSelected')
          : answer.itemIds.map((id) => textOf(q.options, id)).join(', ');
      case 'OPEN_TEXT':
        if ('acceptableAnswers' in answer)
          return t('result.acceptable', { answers: answer.acceptableAnswers.join(' / ') });
        return isEmptyAnswer(answer) ? t('result.emptyAnswer') : answer.text;
      case 'ORDERING':
        if (q.type !== 'ORDERING') return '';
        return answer.order.length === 0
          ? t('result.nothingSelected')
          : answer.order.map((id, i) => `${i + 1}. ${textOf(q.items, id)}`).join(' · ');
      case 'TEXTURE_CLICK': // with its name, below
      case 'MATCHING': // a table, below
        return '';
    }
  };
}

export function ResultItem({ item, number, total }: { item: QuizResultItem; number: number; total: number }) {
  const { t } = useTranslation('quiz-player');
  const typeLabel = useTypeLabel();
  const answerText = useAnswerText();
  const captionId = useId();
  const q = item.question;
  const correct = item.correctAnswer;
  // ASM-071: an area with its name after the letter. The name is data, isolated so that a right-to-left one does not
  // reorder the line around it.
  const areaText = (letter: string, name: string | undefined) =>
    name ? (
      <>
        {t('result.areaBeforeName', { letter })} <bdi>{name}</bdi>
      </>
    ) : (
      t('result.areaUnnamed', { letter })
    );
  const outcome =
    item.outcome === 'correct'
      ? t('result.outcome.correct')
      : item.outcome === 'incorrect'
        ? t('result.outcome.incorrect')
        : t('result.outcome.unanswered');

  return (
    <article className={styles.card} data-question="" data-outcome={item.outcome} aria-labelledby="quiz-step">
      <div className={styles.legend} data-head="">
        <span className={styles.meta}>
          <span>{t('result.questionHeading', { n: number, total })}</span>
          <span>{typeLabel(q.type)}</span>
          <span className={styles.spacer} />
          <span className={styles.tag} data-tone={item.outcome}>
            {outcome} · {t('result.points', { points: item.points, max: item.maxPoints })}
          </span>
        </span>
        <h2 id="quiz-step" tabIndex={-1} className={styles.prompt}>
          {/* A long one keeps the model in the window: it scrolls by itself. */}
          <span key={q.questionId} ref={reachScrolled} className={styles.prompt} data-prompt="">
            {q.questionText}
          </span>
        </h2>
      </div>

      {/* A long item or three columns are wider than a phone: the table scrolls in a box the keyboard reaches (#320). */}
      {q.type === 'MATCHING' ? (
        <ScrollRegion aria-labelledby={captionId}>
          <table className={styles.table}>
            {/* Named like the other tables, by its caption; hidden, the question heading above already says it. */}
            <caption id={captionId} className={styles.visuallyHidden}>
              {t('result.matchingTable')}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t('result.item')}</th>
                <th scope="col">{t('result.match')}</th>
                {correct?.type === 'MATCHING' ? <th scope="col">{t('result.correctMatch')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {q.leftItems.map((left) => {
                const mine = item.answer?.type === 'MATCHING' ? item.answer.matches[left.itemId] : undefined;
                const right = correct?.type === 'MATCHING' ? correct.matches[left.itemId] : undefined;
                return (
                  <tr key={left.itemId}>
                    <th scope="row">{left.text}</th>
                    <td>{mine ? textOf(q.rightItems, mine) : t('result.notMatched')}</td>
                    {correct?.type === 'MATCHING' ? <td>{right ? textOf(q.rightItems, right) : ''}</td> : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollRegion>
      ) : (
        <dl className={styles.answerLine}>
          <dt>{t('result.answer')}</dt>
          <dd>
            {item.answer?.type === 'TEXTURE_CLICK'
              ? areaText(item.answer.letter, item.answerAreaName)
              : answerText(item, item.answer)}
          </dd>
          {correct ? (
            <>
              <dt>{t('result.correctAnswer')}</dt>
              <dd>
                {correct.type === 'TEXTURE_CLICK'
                  ? areaText(correct.letter, correct.areaName)
                  : answerText(item, correct)}
                {correct.type === 'OPEN_TEXT' && correct.exactMatch ? ` ${t('result.exactMatch')}` : ''}
              </dd>
            </>
          ) : null}
        </dl>
      )}

      {item.question.type === 'TEXTURE_CLICK' ? (
        <ResultScene key={item.questionId} item={item} question={item.question} number={number} />
      ) : null}
    </article>
  );
}

/**
 * The model of a question about areas with its hint. A model that is gone leaves neither (#777): a message stands in
 * their place, the answers stay above in words. Its host keys it by the question, so every return asks for the model
 * again, as in the attempt.
 */
function ResultScene({
  item,
  question: q,
  number,
}: {
  item: QuizResultItem;
  question: Extract<QuizResultItem['question'], { type: 'TEXTURE_CLICK' }>;
  number: number;
}) {
  const { t } = useTranslation('quiz-player');
  const sceneRef = useRef<HTMLElement>(null);
  const { inQuestion, slotRef, place, onFullscreenChange } = useSceneBox(canDrawModels());
  const { gone, takesFocus, lost } = useModelGone(q.model.fileId, sceneRef);
  useNoModel(!canDrawModels() || gone);
  // A model that failed to load keeps its place with its own retry; the hint about it goes.
  const [failed, watch] = useViewerFailed(() => undefined);
  const attachScene = useCallback(
    (element: HTMLElement | null) => {
      sceneRef.current = element;
      return watch(element);
    },
    [watch],
  );
  const correct = item.correctAnswer;
  const answeredArea = item.answer?.type === 'TEXTURE_CLICK';
  const announcement = (
    <GoneAnnouncement text={gone && !takesFocus ? `${t('result.modelGoneTitle')}. ${t('result.modelGoneBody')}` : ''} />
  );

  if (gone) {
    return (
      <>
        {announcement}
        <GoneMessage
          tone="info"
          title={t('result.modelGoneTitle')}
          body={t('result.modelGoneBody')}
          takesFocus={takesFocus}
        />
      </>
    );
  }
  return (
    <>
      {announcement}
      {inQuestion ? <div ref={slotRef} data-scene-slot="" data-viewer-fill="" /> : null}
      {place(
        <section
          ref={attachScene}
          className={styles.sceneSlot}
          aria-label={answeredArea ? t('result.scene') : t('result.sceneUnanswered')}
        >
          <LazySection name={t('result.scenePart', { n: number })} fallback={<SceneWait />}>
            <TextureScene
              model={q.model}
              textureId={q.textureId}
              letters={q.letters}
              selectedLetter={item.answer?.type === 'TEXTURE_CLICK' ? item.answer.letter : null}
              correctLetter={correct?.type === 'TEXTURE_CLICK' ? correct.letter : null}
              onUnavailable={() => lost()}
              onFullscreenChange={onFullscreenChange}
            />
          </LazySection>
        </section>,
      )}
      {/* #724: without WebGL 2 the slot says the model cannot be shown: nothing about what is in it. */}
      {canDrawModels() && !failed ? (
        <p className={styles.hint}>{answeredArea ? t('result.sceneHint') : t('result.sceneHintUnanswered')}</p>
      ) : null}
    </>
  );
}
