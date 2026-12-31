// Where a question's model stands on a page with a large scene (#613), the attempt's and the result's: in the page's box
// beside the question from 64rem (`stage`; `null` = not there yet), narrower in the question itself. Outside such a page
// (`undefined`) the model stays put. The model's box is moved, never made again, so the scene stays when the layout changes.
// Not in full screen: taking the box out of the document ends the browser's own full screen, and the new parent may be
// one that the replacement of full screen switched off. The box moves once full screen is over.
import { createContext, createElement, use, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@mish/i18n';
import { inFullscreen } from '@mish/remote-kit/scene-layout';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import styles from './Player.module.css';

export const SceneStageContext = createContext<{ stage: HTMLElement | null; wide: boolean } | undefined>(undefined);

/** A question on a model says there is none to show: the page then lays it out as any other question (#983). */
export const NoModelContext = createContext<(() => () => void) | undefined>(undefined);

export function useNoModel(none: boolean) {
  const report = use(NoModelContext);
  // Before the paint, so the page is not seen in the other layout first.
  useLayoutEffect(() => (none ? report?.() : undefined), [none, report]);
}

/** The shell's wait, which says when it takes long and offers a reload: for the viewer's code on its way. */
export const SceneWaitContext = createContext<RemoteAppProps['Waiting']>(undefined);

/**
 * The model's place in a question. `place` puts the scene there; where the question is narrow the host renders
 * `<div ref={slotRef} data-scene-slot="" data-viewer-fill="" />` where the model belongs. `enabled: false` (nothing can
 * be drawn): the scene stays where it is written. The viewer's `onFullscreenChange` goes to the one returned here; `full`
 * says whether it is in full screen.
 */
export function useSceneBox(enabled = true) {
  const context = use(SceneStageContext);
  const layout = enabled ? context : undefined;
  const [box] = useState(() => {
    const element = document.createElement('div');
    element.className = styles.sceneBox!;
    return element;
  });
  const slotRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const now = { stage: layout?.wide ? layout.stage : null, inQuestion: layout !== undefined && !layout.wide };
  const [placed, setPlaced] = useState(now);
  const held = full || inFullscreen(box);
  if (!held && (placed.stage !== now.stage || placed.inQuestion !== now.inQuestion)) setPlaced(now);
  const { stage, inQuestion } = held ? placed : now;
  // A move after full screen drops the focus, which is on a button of the viewer: it is taken note of before.
  const focusedRef = useRef<HTMLElement>(null);
  const onFullscreenChange = (active: boolean) => {
    const focused = document.activeElement;
    focusedRef.current = !active && focused instanceof HTMLElement && box.contains(focused) ? focused : null;
    setFull(active);
  };
  useLayoutEffect(() => {
    const parent = inQuestion ? slotRef.current : stage;
    // Without a scene in it (a model that is gone) the box leaves the page: an empty stage takes no room.
    if (!box.hasChildNodes()) box.remove();
    else if (parent && box.parentElement !== parent) parent.append(box);
    const focused = focusedRef.current;
    focusedRef.current = null;
    if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
  });
  useLayoutEffect(() => () => box.remove(), [box]);
  const place = (scene: ReactNode): ReactNode => (layout === undefined ? scene : createPortal(scene, box));
  return { inQuestion, slotRef, place, full, onFullscreenChange };
}

/** The wait for the viewer's code, in the model's place. */
export function SceneWait() {
  const { t } = useTranslation('quiz-player');
  const Waiting = use(SceneWaitContext);
  const label = t('player.texture.loadingScene');
  return createElement(
    'div',
    { className: styles.sceneWait },
    Waiting ? createElement(Waiting, { label }) : createElement('p', { role: 'status' }, label),
  );
}

/** A question's text too long for its place scrolls by itself: then the keyboard reaches it too. */
export function reachScrolled(element: HTMLElement | null) {
  if (!element || typeof ResizeObserver === 'undefined') return undefined;
  const observer = new ResizeObserver(() => {
    if (element.scrollHeight > element.clientHeight + 1) element.tabIndex = 0;
    else element.removeAttribute('tabindex');
  });
  observer.observe(element);
  return () => observer.disconnect();
}
