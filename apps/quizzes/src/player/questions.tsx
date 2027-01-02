// The question bodies of the player, one per type (#89). Each is plain controls inside the question's fieldset: native
// radios and checkboxes, a text field, selects for matching and Up/Down buttons for ordering, so every type works with
// the keyboard alone (#39). Texts of the quiz are plain text and rendered as text, never as HTML (R42, S12). An answer is
// reported on every change (`onChange`, saved at once) or, for the open answer while typing, as a draft that is saved
// after a pause and when the field is left (ASM-014).
import { useCallback, useEffect, useId, useRef, useState, use, type ReactElement } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { useWideLayout } from '@mish/remote-kit/scene-layout';
import { SMALL_BAR_QUERY } from './AttemptColumns';
import { Button } from '@mish/ui/button';
import type {
  AttemptQuestion,
  MatchingAttemptQuestion,
  MultipleChoiceAttemptQuestion,
  OpenTextAttemptQuestion,
  OrderingAttemptQuestion,
  SingleChoiceAttemptQuestion,
  StudentAnswer,
  TextureClickAttemptQuestion,
} from '@mish/api-client/assessment';
import { LazySection, lazyRetry, Notification } from '@mish/ui/notification';
import { SceneWait, useNoModel, useSceneBox } from './sceneStage';
import { TrialContext } from './source';
import { FullscreenTimeWarning, TimeWarningContext } from './timeWarning';
import { loadTextureScene } from './sceneCode';
import { useViewerFailed } from './viewerFailed';
import { GoneAnnouncement, GoneMessage, useModelGone } from './modelGone';
import styles from './Player.module.css';
import { canDrawModels } from './webgl';

// The 3D viewer is downloaded only when a texture question is shown (R51, nfr.md: a quiz without one never fetches
// three): its own chunk, imported on first render.
const TextureScene = lazyRetry(loadTextureScene);

/** Longest open answer the server accepts (R42, assessment.yaml OpenTextAnswer.text). */
export const OPEN_ANSWER_MAX = 1000;
/** Pause in typing after which the open answer is saved (ASM-014). */
export const TYPING_PAUSE_MS = 800;

export interface QuestionInputProps<Q extends AttemptQuestion> {
  question: Q;
  answer: StudentAnswer | undefined;
  /** A change, saved at once. */
  onChange: (answer: StudentAnswer) => void;
  /** A change while typing, saved after a pause (`onFlush`). */
  onDraft: (answer: StudentAnswer) => void;
  onFlush: () => void;
  /** The quiz is being handed in. A fieldset around says it too; what stands outside it (full screen) needs to hear. */
  disabled?: boolean;
}

export function SingleChoiceInput({ question, answer, onChange }: QuestionInputProps<SingleChoiceAttemptQuestion>) {
  const nameId = useId();
  const chosen = answer?.type === 'SINGLE_CHOICE' ? answer.itemId : undefined;
  return (
    <div className={styles.options}>
      {question.options.map((option) => (
        <label key={option.itemId} className={styles.option} data-on={chosen === option.itemId || undefined}>
          <input
            type="radio"
            className={styles.box}
            name={nameId}
            checked={chosen === option.itemId}
            onChange={() => onChange({ type: 'SINGLE_CHOICE', itemId: option.itemId })}
          />
          <span>{option.text}</span>
        </label>
      ))}
    </div>
  );
}

export function MultipleChoiceInput({ question, answer, onChange }: QuestionInputProps<MultipleChoiceAttemptQuestion>) {
  const chosen = new Set(answer?.type === 'MULTIPLE_CHOICE' ? answer.itemIds : []);
  return (
    <div className={styles.options}>
      {/* The whole card is the checkbox's label (#250): a click anywhere on it toggles, as for a single choice. */}
      {question.options.map((option) => (
        <label key={option.itemId} className={styles.option} data-on={chosen.has(option.itemId) || undefined}>
          <input
            type="checkbox"
            className={styles.box}
            checked={chosen.has(option.itemId)}
            onChange={(event) => {
              const next = new Set(chosen);
              if (event.currentTarget.checked) next.add(option.itemId);
              else next.delete(option.itemId);
              // In the order of the options (the order of the ids means nothing to the server).
              onChange({
                type: 'MULTIPLE_CHOICE',
                itemIds: question.options.map((o) => o.itemId).filter((id) => next.has(id)),
              });
            }}
          />
          <span>{option.text}</span>
        </label>
      ))}
    </div>
  );
}

export function OpenTextInput({ question, answer, onDraft, onFlush }: QuestionInputProps<OpenTextAttemptQuestion>) {
  const { t } = useTranslation('quiz-player');
  const text = answer?.type === 'OPEN_TEXT' ? answer.text : '';
  // ASM-093: a trial keeps nothing, so nothing here says that it does.
  const trial = use(TrialContext);
  const fieldId = useId();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef(onFlush);
  useEffect(() => {
    flushRef.current = onFlush;
  });
  // Leaving the question (Next, a number, the summary) or the page sends what was typed.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      flushRef.current();
    },
    [],
  );
  return (
    // A native field (label, hint linked by aria-describedby): the text-field entry of @mish/ui would add React Aria's
    // field stack to the attempt route's shared budget (nfr.md 270 kB, measured in e2e quiz-network.spec.ts).
    <div className={styles.openField}>
      <label htmlFor={fieldId} className={styles.fieldLabel}>
        {t('player.open.label')}
      </label>
      {/* The teacher's hint: text that stays while the student types, not a placeholder (#1045). */}
      {question.placeholder ? (
        <p id={`${fieldId}-teacher`} className={styles.teacherHint}>
          {question.placeholder}
        </p>
      ) : null}
      <input
        id={fieldId}
        type="text"
        className={styles.input}
        aria-describedby={`${question.placeholder ? `${fieldId}-teacher ` : ''}${fieldId}-hint`}
        maxLength={OPEN_ANSWER_MAX}
        value={text}
        onChange={(event) => {
          onDraft({ type: 'OPEN_TEXT', text: event.currentTarget.value });
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            flushRef.current();
          }, TYPING_PAUSE_MS);
        }}
        onBlur={() => {
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = null;
          flushRef.current();
        }}
      />
      <p id={`${fieldId}-hint`} className={styles.hint}>
        {/* ASM-094: whether diacritics count is said before the answer is written. */}
        {question.requireDiacritics
          ? trial
            ? t('player.open.hintTrialDiacritics')
            : t('player.open.hintDiacritics')
          : trial
            ? t('player.open.hintTrial')
            : t('player.open.hint')}
      </p>
    </div>
  );
}

export function MatchingInput({ question, answer, onChange }: QuestionInputProps<MatchingAttemptQuestion>) {
  const { t } = useTranslation('quiz-player');
  const matches = answer?.type === 'MATCHING' ? answer.matches : {};
  return (
    <div className={styles.pairs}>
      {question.leftItems.map((left) => {
        return (
          <div key={left.itemId} className={styles.pair}>
            <span className={styles.pairLeft}>{left.text}</span>
            <span aria-hidden="true" className={styles.arrow}>
              →
            </span>
            <select
              className={styles.select}
              aria-label={t('player.matching.select', { item: left.text })}
              value={matches[left.itemId] ?? ''}
              onChange={(event) => {
                const next = { ...matches };
                if (event.currentTarget.value) next[left.itemId] = event.currentTarget.value;
                else delete next[left.itemId];
                onChange({ type: 'MATCHING', matches: next });
              }}
            >
              <option value="">{t('player.matching.none')}</option>
              {question.rightItems.map((right) => (
                <option key={right.itemId} value={right.itemId}>
                  {right.text}
                </option>
              ))}
            </select>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The order an ordering question shows (R41): the order the server shuffled for this attempt until the student moves
 * something; the saved order after that (items it lacks follow in the shuffled order). It is an answer only once the
 * student moved an item or said the order is right (ASM-026, #1000): opening and leaving the question saves nothing.
 */
function shownOrder(question: OrderingAttemptQuestion, answer: StudentAnswer | undefined): string[] {
  const known = new Set(question.items.map((i) => i.itemId));
  const saved = answer?.type === 'ORDERING' ? answer.order.filter((id) => known.has(id)) : [];
  return [...saved, ...question.items.map((i) => i.itemId).filter((id) => !saved.includes(id))];
}

export function OrderingInput({ question, answer, onChange }: QuestionInputProps<OrderingAttemptQuestion>) {
  const { t } = useTranslation('quiz-player');
  const [announcement, setAnnouncement] = useState('');
  const byId = new Map(question.items.map((item) => [item.itemId, item]));
  const order = shownOrder(question, answer);
  const move = (index: number, by: -1 | 1) => {
    const next = [...order];
    const [id] = next.splice(index, 1);
    next.splice(index + by, 0, id!);
    onChange({ type: 'ORDERING', order: next });
    setAnnouncement(
      t('player.ordering.moved', { item: byId.get(id!)?.text ?? '', position: index + by + 1, total: next.length }),
    );
  };
  return (
    <>
      <ol className={styles.order}>
        {order.map((id, index) => {
          const text = byId.get(id)?.text ?? '';
          return (
            <li key={id} className={styles.orderRow}>
              <span className={styles.orderNumber} aria-hidden="true">
                {index + 1}.
              </span>
              <span className={styles.orderText}>{text}</span>
              <span className={styles.orderButtons}>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={t('player.ordering.up', { item: text })}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={t('player.ordering.down', { item: text })}
                  disabled={index === order.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      {/* Stays after the press, so the keyboard does not lose its place; a second press changes nothing. */}
      <Button
        variant="secondary"
        onPress={() => {
          if (answer?.type !== 'ORDERING') onChange({ type: 'ORDERING', order });
        }}
      >
        {t('player.ordering.confirm')}
      </Button>
      <p role="status" className={styles.visuallyHidden}>
        {announcement}
      </p>
    </>
  );
}

export function TextureInput({
  question,
  answer,
  onChange,
  disabled,
}: QuestionInputProps<TextureClickAttemptQuestion>) {
  const { t } = useTranslation('quiz-player');
  const nameId = useId();
  // The attempt page `/:quizId/attempt`: the quiz of a click on the model in T2 (AN-7).
  const params = useParams();
  const quizId = use(TrialContext) ? undefined : params.quizId;
  const chosen = answer?.type === 'TEXTURE_CLICK' ? answer.letter : undefined;
  const pick = (letter: string) => onChange({ type: 'TEXTURE_CLICK', letter });
  // #720: without the model the letters mean nothing, so none are offered; an answer given elsewhere stays.
  const [canDraw] = useState(canDrawModels);
  // #777: the same when the model is gone (unpublished or deleted).
  const sceneRef = useRef<HTMLElement>(null);
  const lettersRef = useRef<HTMLFieldSetElement>(null);
  const { gone, takesFocus, lost } = useModelGone(question.questionId, sceneRef, lettersRef);
  useNoModel(!canDraw || gone);
  const { inQuestion, slotRef, place, full, onFullscreenChange } = useSceneBox();
  // #999: a phone, also on its side beside the model: little room, so the letters come before the long instruction.
  const small = useWideLayout(undefined, undefined, SMALL_BAR_QUERY) || inQuestion;
  // The model may stay from one question to the next: a press on it belongs to the question it began on, so that a
  // click that ends late never answers the next one.
  const pressedRef = useRef<string>(undefined);
  const timeWarning = use(TimeWarningContext);
  // A model that failed to load keeps its place with its own retry; nothing that points to it stays.
  const [failed, watch] = useViewerFailed(() => {
    if (lettersRef.current?.contains(document.activeElement)) document.getElementById('quiz-step')?.focus();
  });
  // One ref for as long as the question lives: a new one every render would take the watch off the viewer and on again.
  const attachScene = useCallback(
    (element: HTMLElement | null) => {
      sceneRef.current = element;
      return watch(element);
    },
    [watch],
  );
  const announcement = (
    <GoneAnnouncement
      text={gone && !takesFocus ? `${t('player.texture.modelGoneTitle')}. ${t('player.texture.modelGoneBody')}` : ''}
    />
  );
  if (!canDraw || gone) {
    return (
      <>
        {announcement}
        {gone ? (
          <GoneMessage
            tone="warning"
            title={t('player.texture.modelGoneTitle')}
            body={t('player.texture.modelGoneBody')}
            takesFocus={takesFocus}
          />
        ) : (
          <Notification tone="warning" live="polite" title={t('player.texture.noModelTitle')}>
            {t('player.texture.noModelBody')}
          </Notification>
        )}
        {chosen ? <p className={styles.hint}>{t('player.texture.answered', { letter: chosen })}</p> : null}
      </>
    );
  }
  // The keyboard alternative of clicking the model (#41): a radio per letter, names of areas never shown (R50).
  // One copy at a time: in the page, or in the viewer's full screen (#613).
  const letters = (
    <fieldset ref={lettersRef} className={styles.letters} disabled={disabled}>
      <legend className={styles.lettersLegend}>{t('player.texture.letters')}</legend>
      <div className={styles.letterOptions}>
        {question.letters.map(({ letter, color }) => (
          <label key={letter} className={styles.letterOption} data-on={chosen === letter || undefined}>
            <input
              type="radio"
              name={nameId}
              checked={chosen === letter}
              aria-label={t('player.texture.letter', { letter })}
              onChange={() => pick(letter)}
            />
            <span className={styles.sample} style={{ backgroundColor: color }} aria-hidden="true" />
            <span aria-hidden="true">{letter}</span>
          </label>
        ))}
      </div>
      <p className={styles.hint}>{t('player.texture.lettersHint')}</p>
    </fieldset>
  );
  // In full screen the page with the question and the warning about the time is out of sight.
  const inFullscreen =
    full && (!failed || timeWarning?.up) ? (
      <div className={styles.fullQuestion}>
        <FullscreenTimeWarning />
        {failed ? null : (
          <div className={styles.fullScroll}>
            <p className={styles.prompt}>{question.questionText}</p>
            {letters}
          </div>
        )}
      </div>
    ) : undefined;
  const scene = (
    <section
      ref={attachScene}
      className={styles.sceneSlot}
      aria-label={t('player.texture.scene')}
      onPointerDownCapture={() => {
        pressedRef.current = question.questionId;
      }}
    >
      <LazySection fallback={<SceneWait />}>
        <TextureScene
          model={question.model}
          textureId={question.textureId}
          letters={question.letters}
          selectedLetter={chosen ?? null}
          onSelectLetter={(letter) => {
            // Like the radios, not while the quiz is being handed in.
            if (pressedRef.current === question.questionId && !lettersRef.current?.closest('fieldset:disabled'))
              pick(letter);
          }}
          onUnavailable={() => lost()}
          fullscreenContent={inFullscreen}
          onFullscreenChange={(active) => {
            onFullscreenChange(active);
            timeWarning?.onFullscreen(active);
          }}
          {...(quizId ? { quizId } : {})}
        />
      </LazySection>
    </section>
  );
  const hint = <p className={styles.hint}>{t('player.texture.hint')}</p>;
  // Seen, not said: a screen reader hears the pick from the radio, and from the viewer's row after a press on the model.
  const status = (
    <p className={styles.hint}>
      {chosen
        ? t('player.texture.selected', { letter: chosen })
        : small
          ? t('player.texture.tap')
          : t('player.texture.nothing')}
    </p>
  );
  return (
    <>
      {announcement}
      {/* Narrow: above the model one short line, how to answer or what is picked, seen without scrolling to the letters;
          the whole instruction stands under them, so the model starts higher and the letters are seen with it (#999). */}
      {failed ? null : small ? status : hint}
      {inQuestion ? <div ref={slotRef} data-scene-slot="" data-viewer-fill="" /> : null}
      {place(scene)}
      {failed ? (
        chosen ? (
          <p className={styles.hint}>{t('player.texture.answered', { letter: chosen })}</p>
        ) : null
      ) : (
        <>
          {full ? null : letters}
          {small ? hint : status}
        </>
      )}
    </>
  );
}

/** The body of a question by its type. */
export function QuestionInput(props: QuestionInputProps<AttemptQuestion>): ReactElement {
  const { question } = props;
  switch (question.type) {
    case 'SINGLE_CHOICE':
      return <SingleChoiceInput {...props} question={question} />;
    case 'MULTIPLE_CHOICE':
      return <MultipleChoiceInput {...props} question={question} />;
    case 'OPEN_TEXT':
      return <OpenTextInput {...props} question={question} />;
    case 'MATCHING':
      return <MatchingInput {...props} question={question} />;
    case 'ORDERING':
      return <OrderingInput {...props} question={question} />;
    case 'TEXTURE_CLICK':
      return <TextureInput {...props} question={question} />;
  }
}
