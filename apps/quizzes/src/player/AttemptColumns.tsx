// The layout of the running attempt and of its result (#613): one bar above everything; a question on a model has its text and letters
// beside the model from 64rem, and narrower the model between its text and the letters. Every other question is one
// column, on a computer as wide as the header's row. The question puts its model into the stage or into itself (SceneStageContext). Previous / Next close
// the text column (under it beside a model, else at the page's foot), so they come before the stage in the DOM: Tab goes
// down the column first, then into the scene beside it.
import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { looseSceneRule, useWideColumns, useWideLayout } from '@mish/remote-kit/scene-layout';
import { SidePanelEdge } from '@mish/remote-kit/side-panel';
import { NoModelContext, SceneStageContext } from './sceneStage';
import styles from './AttemptColumns.module.css';

/** #999: a phone, upright or on its side: the bar of an attempt is one row (the stylesheets' small bar). */
export const SMALL_BAR_QUERY = '(width < 40rem), (width < 64rem) and (height < 35rem)';

/** #999: a window too low for a stuck bar: the time and the state of saving stand in the foot, which stays. */
export const LOW_QUERY = '(width < 64rem) and (height < 35rem)';

/** The model stands beside the question: a computer, and a phone on its side (#999; AttemptColumns.module.css). */
const BESIDE_QUERY = '(width >= 64rem), (width >= 40rem) and (height < 35rem) and (orientation: landscape)';

/** What gets the keyboard must not stay under a bar, the stuck scene or the foot of the page. */
function revealFocused(root: HTMLElement, target: HTMLElement, again = true) {
  requestAnimationFrame(() => {
    // The keyboard only: a press on something half covered must not move it from under the pointer.
    if (document.activeElement !== target || !target.matches(':focus-visible')) return;
    // In the viewer's full screen there is no bar or foot over anything.
    if (target.closest('[data-fullscreen-content]')) return;
    const stuck = (selector: string) => {
      const element = root.querySelector<HTMLElement>(selector);
      if (!element || element.contains(target) || getComputedStyle(element).position !== 'sticky') return null;
      return element.getBoundingClientRect();
    };
    // The page's scroll padding holds the room of the shell's header (it comes back on a scroll up) and cookie bar.
    const page = getComputedStyle(document.documentElement);
    const header = parseFloat(page.scrollPaddingTop) || 0;
    const top = Math.max(header, stuck('[data-bar]')?.bottom ?? 0, stuck('[data-scene-slot]')?.bottom ?? 0);
    const below = window.innerHeight - (parseFloat(page.scrollPaddingBottom) || 0);
    const bottom = Math.min(below, stuck('[data-foot]')?.top ?? below);
    // A radio or a checkbox is seen as its whole tile.
    const tile = target.matches('input[type=radio], input[type=checkbox]') ? target.closest('label') : null;
    // First inside what scrolls by itself (the column beside the scene).
    (tile ?? target).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const box = (tile ?? target).getBoundingClientRect();
    const by = box.top < top ? box.top - top : box.bottom > bottom ? Math.min(box.bottom - bottom, box.top - top) : 0;
    if (by === 0) return;
    window.scrollBy(0, by);
    // At the page's end the bar is pushed up and comes back with the scroll: one more look.
    if (again) revealFocused(root, target, false);
  });
}

export function AttemptColumns({
  bar,
  messages,
  foot,
  model,
  quizModel,
  children,
}: {
  bar: ReactNode;
  /** Notices about the attempt: with the question, never over the model. */
  messages: ReactNode;
  /** Previous / Next. */
  foot: ReactNode;
  /** The question on screen is one on a model: its id, else `null`. */
  model: string | null;
  /** Some question of the quiz is on a model. */
  quizModel: boolean;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const { t } = useTranslation('quiz-player');
  // #995: from the edge the keyboard goes, in the other layout, to the question.
  const wide = useWideColumns(
    rootRef,
    (lost) =>
      lost.closest('[data-side-panel-edge]') ? rootRef.current?.querySelector<HTMLElement>('#quiz-step') : null,
    BESIDE_QUERY,
  );
  // The edge that sets the column's width and folds the question is a computer's.
  const computer = useWideLayout();
  const [withoutModel, setWithoutModel] = useState(0);
  const sayNoModel = useCallback(() => {
    setWithoutModel((count) => count + 1);
    return () => setWithoutModel((count) => count - 1);
  }, []);

  // #995: a folded question stays folded until another one is shown (its number in the bar).
  const [foldedOn, setFoldedOn] = useState<string | null>(null);
  if (foldedOn !== null && foldedOn !== model) setFoldedOn(null);
  const beside = computer && wide && model !== null && withoutModel === 0;
  const folded = beside && foldedOn === model;

  // Heights the styles need: the bar's, and the stuck narrow scene's (looseSceneRule says whether it sticks). Nothing is
  // written in the report of an observer (a "ResizeObserver loop").
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const slot = root.querySelector<HTMLElement>('[data-scene-slot]');
    const foot = root.querySelector<HTMLElement>('[data-foot]');
    const isLoose = looseSceneRule();
    let frame = 0;
    const measure = () => {
      const loose = isLoose();
      root.toggleAttribute('data-loose', loose);
      root.style.setProperty('--quiz-bar', `${barRef.current?.getBoundingClientRect().height ?? 0}px`);
      root.style.setProperty('--quiz-foot', `${foot?.getBoundingClientRect().height ?? 0}px`);
      root.style.setProperty('--quiz-scene', `${loose || !slot ? 0 : slot.getBoundingClientRect().height}px`);
    };
    measure();
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    for (const element of [slot, foot, barRef.current, probeRef.current]) if (element) observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [model, wide]);

  return (
    <div
      ref={rootRef}
      className={styles.layout}
      data-model={model === null || withoutModel > 0 ? undefined : ''}
      data-quiz-model={quizModel ? '' : undefined}
      data-folded={folded ? '' : undefined}
      onFocus={(event: FocusEvent<HTMLElement>) => revealFocused(event.currentTarget, event.target)}
    >
      <span ref={probeRef} className={styles.textProbe} aria-hidden="true" />
      <div ref={barRef} className={styles.bar} data-bar="">
        {bar}
      </div>
      <div className={styles.messages}>{messages}</div>
      <div className={styles.main}>
        <NoModelContext value={sayNoModel}>
          <SceneStageContext value={{ stage, wide }}>{children}</SceneStageContext>
        </NoModelContext>
      </div>
      <div className={styles.foot} data-foot="">
        {foot}
      </div>
      {beside ? (
        <SidePanelEdge
          folded={folded}
          onFold={(fold) => setFoldedOn(fold ? model : null)}
          labels={{
            width: t('common:sidePanel.width'),
            value: (percent) => t('common:sidePanel.value', { percent }),
            fold: t('player.question.hide'),
            unfold: t('player.question.show'),
          }}
        />
      ) : null}
      {/* `data-viewer-fill`: the viewer takes the height of its box (@mish/3d-viewer). */}
      <div ref={setStage} className={styles.stage} data-stage="" data-viewer-fill="" />
    </div>
  );
}
