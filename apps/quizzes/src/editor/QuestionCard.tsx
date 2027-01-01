import { useId, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { DragHandle } from '@mish/remote-kit/drag-handle';
import { ALT_ARROWS, altArrow } from '@mish/remote-kit/drag-order';
import { MoreMenu } from '@mish/remote-kit/more-menu';
import { Button } from '@mish/ui/button';
import { TextField } from '@mish/ui/text-field';
import { QUIZ_LIMITS } from '@mish/quiz-core';
import type { EditorFinding } from './check';
import type { DraftQuestion } from './draft';
import { Field, NUMBER_INPUT_MAX, TextArea } from './fields';
import { findingText, typeLabel } from './findingText';
import { ChoiceBody, MatchingBody, OpenBody, OrderingBody } from './QuestionBodies';
import { TextureBody } from './TextureBody';
import type { CardControl } from './useEditorFocus';
import type { LoadedModel } from './useModels';
import styles from './Editor.module.css';

export interface QuestionCardProps {
  question: DraftQuestion;
  /** 0-based position. */
  index: number;
  total: number;
  expanded: boolean;
  /** From the check, live: true when something is wrong, false while only unfilled, absent when all is well. */
  mark: boolean | undefined;
  /** Findings shown in the card after a refused save, by pointer (fields mark themselves from `messages`). */
  messages: ReadonlyMap<string, string>;
  /** Findings of the question that no single field shows. */
  cardFindings: readonly EditorFinding[];
  model: LoadedModel | undefined;
  pickedName: string | undefined;
  sceneOpen: boolean;
  announce: (message: string) => void;
  onChange: (question: DraftQuestion) => void;
  onToggle: () => void;
  onRemove: () => void;
  onDuplicate: () => void;
  /** `control`: what of the header keeps the keyboard. */
  onMove: (to: number, control: CardControl) => void;
  onDrag: (event: PointerEvent<HTMLElement>) => void;
  /** Another model took the correct area away. */
  areaCleared: boolean;
  onChooseModel: () => void;
  onToggleScene: () => void;
}

/** Pointers a text field of the card shows itself (the rest are listed under the fields, as the board does). */
export const FIELD_POINTER = /\/(questionText|points|text|areaId|modelId|textureId)$|\/acceptableAnswers\/\d+$/;

/**
 * One question (board KvizEditor, "editor-card"): header with the grip, number, type, state, expand and the menu (move,
 * duplicate, delete), body with the shared text and points and the part of the type. Alt+↑ / Alt+↓ on the header move
 * it; the body, with its fields, takes no keys.
 */
export function QuestionCard(props: QuestionCardProps) {
  const { question: q, index, total, expanded, mark, messages, cardFindings } = props;
  const { t } = useTranslation('quiz-editor');
  const cardId = useId();
  const n = index + 1;
  const pointer = `/questions/${index}`;
  const shared = { pointer, announce: props.announce, messages };
  const body = (() => {
    switch (q.type) {
      case 'SINGLE_CHOICE':
      case 'MULTIPLE_CHOICE':
        return <ChoiceBody {...shared} question={q} onChange={props.onChange} />;
      case 'OPEN_TEXT':
        return <OpenBody {...shared} question={q} onChange={props.onChange} />;
      case 'MATCHING':
        return <MatchingBody {...shared} question={q} onChange={props.onChange} />;
      case 'ORDERING':
        return <OrderingBody {...shared} question={q} onChange={props.onChange} />;
      case 'TEXTURE_CLICK':
        return (
          <TextureBody
            {...shared}
            question={q}
            onChange={props.onChange}
            model={props.model}
            pickedName={props.pickedName}
            onChoose={props.onChooseModel}
            sceneOpen={props.sceneOpen}
            onToggleScene={props.onToggleScene}
            areaCleared={props.areaCleared}
          />
        );
    }
  })();
  const textError = messages.get(`${pointer}/questionText`);
  const pointsError = messages.get(`${pointer}/points`);
  const onKeyDown = (event: KeyboardEvent) => {
    const by = altArrow(event);
    // Not from the open menu, whose keys reach here through React but not through the page.
    if (!by || !event.currentTarget.contains(event.target as Node)) return;
    // Before the menu's button, which opens on an arrow down.
    event.preventDefault();
    event.stopPropagation();
    const control = (event.target as HTMLElement).closest<HTMLElement>('[data-control]')?.dataset['control'];
    props.onMove(index + by, (control ?? 'title') as CardControl);
  };
  return (
    <section
      className={`${styles.card} ${mark && messages.size > 0 ? styles.cardInvalid : ''}`}
      aria-labelledby={`${cardId}-title`}
      data-question={q.uid}
    >
      <header className={styles.cardHeader} onKeyDownCapture={onKeyDown}>
        <DragHandle onPointerDown={props.onDrag} />
        <h3 id={`${cardId}-title`} tabIndex={-1} data-field={pointer} className={styles.cardTitle}>
          <span>{t('card.label', { n })}</span>
          <span className={styles.cardType}>{typeLabel(t, q.type)}</span>
        </h3>
        <span className={styles.spacer} />
        {mark === false ? null : (
          <span className={`${styles.tag} ${mark ? styles.tagBad : styles.tagOk}`}>
            {mark ? t('card.bad') : t('card.ok')}
          </span>
        )}
        <Button
          variant="quiet"
          aria-expanded={expanded}
          aria-controls={`${cardId}-body`}
          aria-label={expanded ? t('card.collapseOf', { n }) : t('card.expandOf', { n })}
          data-control="toggle"
          onPress={props.onToggle}
        >
          {expanded ? t('card.collapse') : t('card.expand')}
        </Button>
        <MoreMenu
          label={t('card.menuOf', { n })}
          actions={[
            {
              label: t('card.up'),
              shortcut: ALT_ARROWS.up,
              isDisabled: index === 0,
              run: () => props.onMove(index - 1, 'menu'),
            },
            {
              label: t('card.down'),
              shortcut: ALT_ARROWS.down,
              isDisabled: index === total - 1,
              run: () => props.onMove(index + 1, 'menu'),
            },
            { label: t('card.duplicate'), run: props.onDuplicate },
            { label: t('card.remove'), run: props.onRemove },
          ]}
        />
        {expanded ? null : <p className={styles.snippet}>{q.text.trim() || t('card.noText')}</p>}
      </header>
      {expanded ? (
        <div id={`${cardId}-body`} className={styles.cardBody}>
          <div className={styles.gridText}>
            {/* Up to 2000 characters (R42): a multi-line field, not one line (DEVCR-M3-8 N3). */}
            <TextArea
              pointer={`${pointer}/questionText`}
              label={t('card.text')}
              value={q.text}
              rows={2}
              maxLength={QUIZ_LIMITS.questionTextMax}
              onChange={(text) => props.onChange({ ...q, text })}
              {...(textError ? { errorMessage: textError } : {})}
            />
            <Field pointer={`${pointer}/points`}>
              <TextField
                label={t('card.points')}
                value={q.points}
                inputMode="numeric"
                maxLength={NUMBER_INPUT_MAX}
                onChange={(points) => props.onChange({ ...q, points })}
                {...(pointsError ? { isInvalid: true, errorMessage: pointsError } : {})}
              />
            </Field>
          </div>
          {body}
          {cardFindings.length > 0 ? (
            <ul className={styles.errors}>
              {cardFindings.map((f) => (
                <li key={`${f.pointer} ${f.code}`} className={styles.error}>
                  {findingText(t, f)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
