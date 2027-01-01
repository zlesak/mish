// The outline of the quiz (QZ-052): the way of editing, the name and the settings, and the questions with their points,
// the picture of their model and what the check says of them.
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { DragHandle } from '@mish/remote-kit/drag-handle';
import { ALT_ARROWS, altArrow, startDrag } from '@mish/remote-kit/drag-order';
import { ModelThumb } from '@mish/remote-kit/model-thumb';
import { MoreMenu } from '@mish/remote-kit/more-menu';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import { OutlinePanel } from '@mish/ui/outline-panel';
import { ViewSwitch } from '@mish/ui/view-switch';
import { AddQuestion } from './AddQuestion';
import type { Draft } from './draft';
import { ADD_ANCHOR, Field } from './fields';
import type { Control, useEditorFocus } from './useEditorFocus';
import type { LoadedModel } from './useModels';
import type { Undo } from './quizDraft';
import styles from './Editor.module.css';

/** What the check says of a row: broken, only a warning, or only not filled in yet. */
export type Mark = 'fault' | 'warn' | 'todo';

export interface OutlineProps {
  draft: Draft;
  current: string | null;
  undo: Undo | null;
  /** By the position of the question; under -1 the name and the settings. */
  marks: ReadonlyMap<number, Mark>;
  models: ReadonlyMap<string, LoadedModel>;
  actions: Pick<
    ReturnType<typeof useEditorFocus>,
    'open' | 'addQuestion' | 'removeQuestion' | 'duplicateQuestion' | 'moveQuestion' | 'undoChange'
  >;
  /** What the summary of the quiz says: how many questions and points. */
  counts: string;
  points: number;
  whole: boolean;
  onWholeChange: (whole: boolean) => void;
  narrow: boolean;
  /** Narrow windows: whether the panel is open. */
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Long enough for a closed panel to be done with the focus. */
const LEAVE_MS = 60;
const MENU = '[data-control="menu"]';

export function Outline(props: OutlineProps) {
  const { draft, current, undo, marks, models, actions, whole, narrow, isOpen, onOpenChange } = props;
  const { questions } = draft;
  const { t } = useTranslation('quiz-editor');
  const listRef = useRef<HTMLOListElement>(null);
  const total = questions.length;
  const at = questions.findIndex((q) => q.uid === current);
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-outline-row]') ?? []);
  /** What goes to the questions: the panel of a narrow window closes first, and gives its focus back before. */
  const leave = (act: () => void) => {
    if (!narrow || !isOpen) return act();
    onOpenChange(false);
    setTimeout(act, LEAVE_MS);
  };
  // A drag outlasts the render it started in: at the release the question is found again by its id.
  const latestRef = useRef({ questions, actions });
  useLayoutEffect(() => {
    latestRef.current = { questions, actions };
  });
  const drop = (uid: string, to: number) => {
    const now = latestRef.current;
    const from = now.questions.findIndex((q) => q.uid === uid);
    if (from >= 0) now.actions.moveQuestion(from, to, 'row', 'title');
  };
  const choose = (uid: string | null) => {
    if (narrow) leave(() => actions.open(uid));
    // Beside the questions the keyboard stays on the row.
    else actions.open(uid, true);
  };

  const mark = (of: number): ReactNode => {
    const kind = marks.get(of);
    if (!kind) return null;
    const label =
      kind === 'fault' ? t('outline.fault') : kind === 'warn' ? t('outline.warning') : t('outline.unfilled');
    return <span role="img" aria-label={label} className={`${styles.mark} ${styles[kind]}`} />;
  };
  const moved = undo?.kind === 'moved' ? undo : null;
  const takeBack = (
    <div className={styles.rowUndo}>
      <Button variant="quiet" onPress={() => actions.undoChange('row')}>
        {t('questions.undo')}
      </Button>
    </div>
  );

  const items = questions.map((question, index) => {
    const n = index + 1;
    const move = (to: number, control: Control) => actions.moveQuestion(index, to, 'row', control);
    const onKeyDown = (event: KeyboardEvent) => {
      const by = altArrow(event);
      const from = event.target as HTMLElement;
      // Not from the open menu, whose keys reach here through React but not through the page.
      if (!by || !event.currentTarget.contains(from)) return;
      // Before the menu's button, which opens on an arrow down.
      event.preventDefault();
      event.stopPropagation();
      move(index + by, from.closest(MENU) ? 'menu' : 'title');
    };
    const pictured = question.type === 'TEXTURE_CLICK' && question.modelId ? question.modelId : null;
    const text = question.text.trim();
    return (
      <li key={question.uid} className={styles.outlineRow} data-outline-row={question.uid} onKeyDownCapture={onKeyDown}>
        <DragHandle onPointerDown={(event) => startDrag(event, rows, index, (to) => drop(question.uid, to))} />
        <button
          type="button"
          className={styles.outlineItem}
          data-outline-item=""
          aria-current={question.uid === current ? 'true' : undefined}
          onClick={(event) => {
            // WebKit does not focus a clicked button.
            event.currentTarget.focus();
            choose(question.uid);
          }}
        >
          <span className={styles.outlineNumber}>{n}</span>{' '}
          <span className={text ? styles.outlineText : `${styles.outlineText} ${styles.muted}`}>
            {text || t('outline.noText')}
          </span>{' '}
          {mark(index)} <span className={styles.outlinePoints}>{t('outline.points', { points: question.points })}</span>
        </button>
        {pictured ? (
          <span className={styles.outlineThumb} aria-hidden="true">
            <ModelThumb modelId={pictured} pictureId={models.get(pictured)?.model?.pictureId} />
          </span>
        ) : null}
        <MoreMenu
          label={t('outline.menuOf', { n })}
          actions={[
            {
              label: t('card.up'),
              shortcut: ALT_ARROWS.up,
              isDisabled: index === 0,
              run: () => move(index - 1, 'menu'),
            },
            {
              label: t('card.down'),
              shortcut: ALT_ARROWS.down,
              isDisabled: index === total - 1,
              run: () => move(index + 1, 'menu'),
            },
            { label: t('card.duplicate'), run: () => leave(() => actions.duplicateQuestion(index)) },
            { label: t('card.remove'), run: () => actions.removeQuestion(index, 'row') },
          ]}
        />
        {moved?.uid === question.uid ? takeBack : null}
      </li>
    );
  });
  if (undo?.kind === 'removed')
    items.splice(
      undo.index,
      0,
      <li key="gone" className={styles.outlineRow} data-outline-gone="">
        {takeBack}
      </li>,
    );

  const count = t('outline.questions', { count: total });
  // The points beside a question's short name only: with the settings' name the line does not fit a phone of 320 px.
  const summary =
    at < 0
      ? `${t('basics.title')} · ${count}`
      : `${t('card.label', { n: at + 1 })} · ${count} · ${t('outline.points', { points: props.points })}`;

  return (
    <OutlinePanel
      title={t('outline.title')}
      summary={summary}
      closeLabel={t('common:lazyFailed.close')}
      open={isOpen}
      onOpenChange={onOpenChange}
      dialog={LazyDialog}
    >
      <p className={styles.muted}>{props.counts}</p>
      <ViewSwitch
        label={t('outline.view')}
        value={String(whole)}
        options={[true, false].map((value) => ({
          id: String(value),
          label: value ? t('outline.whole') : t('outline.byQuestion'),
        }))}
        onChange={(value) => leave(() => props.onWholeChange(value === 'true'))}
      />
      <nav className={styles.outlineNav} aria-label={t('questions.title')}>
        {narrow ? (
          // The panel covers the editor's announcements.
          <p role="status" className={styles.visuallyHidden}>
            {!undo
              ? null
              : undo.kind === 'removed'
                ? t('announce.removed', { n: undo.index + 1 })
                : t('announce.moved', { n: questions.findIndex((q) => q.uid === undo.uid) + 1, total })}
          </p>
        ) : null}
        <ol ref={listRef} className={styles.outlineList}>
          <li className={`${styles.outlineRow} ${styles.outlineBasics}`}>
            <button
              type="button"
              className={styles.outlineItem}
              aria-current={current === null ? 'true' : undefined}
              onClick={(event) => {
                event.currentTarget.focus();
                choose(null);
              }}
            >
              <span className={styles.outlineText}>{t('basics.title')}</span> {mark(-1)}
            </button>
          </li>
          {items}
        </ol>
      </nav>
      <Field pointer={ADD_ANCHOR}>
        <AddQuestion total={total} onAdd={(type) => leave(() => actions.addQuestion(type))} />
      </Field>
    </OutlinePanel>
  );
}
