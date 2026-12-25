import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AreaPick } from '../scene/types';
import { findArea, offeringTexture, type ViewerArea } from './areas';
import type { ViewerSettings } from './viewerProps';

/** A highlight asked for from outside, by the model it belongs to. */
export interface HighlightRequest {
  modelId: string;
  textureId: string;
  color: string;
}

/**
 * The area a request from outside means: a known area of that texture (colour tolerance as for clicks), or `null` for
 * an unknown texture or colour – a no-op with a warning in development, e.g. a link to an area whose CSV row was
 * removed in a newer version of the model.
 */
export function resolveArea(areas: readonly ViewerArea[], request: HighlightRequest) {
  const area = findArea(areas, request.textureId, request.color) ?? null;
  if (!area && process.env.NODE_ENV !== 'production') {
    console.warn('@mish/3d-viewer highlightArea: no such area, nothing highlighted', request);
  }
  return area;
}

/**
 * The selection of the scene and of the fallback: the viewer's own, or the host's where it controls it. Another model
 * drops the own one – its areas and their mask textures belong to the previous model (#476).
 */
export function useAreaSelection({
  activeModelId,
  highlightedArea,
  initial = null,
  onModelSwitch,
}: {
  activeModelId: string | null;
  highlightedArea: ViewerArea | null | undefined;
  initial?: ViewerArea | null;
  /** Called while rendering, with the drop: what else belongs to the previous model. */
  onModelSwitch?: () => void;
}) {
  const [selected, setSelected] = useState(initial);
  const [shownModel, setShownModel] = useState(activeModelId);
  if (shownModel !== activeModelId) {
    setShownModel(activeModelId);
    onModelSwitch?.();
    setSelected(null);
  }
  const current = highlightedArea !== undefined ? highlightedArea : selected;
  return { selected, setSelected, current };
}

/**
 * The drop of the own selection on another model or area texture, a second time as an update of its own: the one made
 * while rendering does not last. An area set again as it already is (a pressed link to the selected area) can stay
 * queued in React, and is then replayed over that drop, with or without a transition (#476).
 */
export function useDropForGood(
  modelId: string | null | undefined,
  textureId: string | null | undefined,
  setSelected: (update: (selected: ViewerArea | null) => ViewerArea | null) => void,
) {
  const committedRef = useRef({ modelId, textureId });
  useLayoutEffect(() => {
    const before = committedRef.current;
    committedRef.current = { modelId, textureId };
    if (before.modelId !== modelId) setSelected(() => null);
    else if (before.textureId !== textureId && textureId !== undefined)
      setSelected((selected) => (selected && selected.textureId !== textureId ? null : selected));
  }, [modelId, textureId, setSelected]);
}

/**
 * The selection of the scene. Without effects: the controller, made after it, selects through `selectArea`; what the
 * host is told of a dropped selection is `useSelectionDrops`, later in the order of effects.
 */
export function useSceneSelection(
  {
    models,
    activeModelId,
    activeTextureId,
    highlightedArea,
    correctArea,
    initialSelected,
  }: Pick<ViewerSettings, 'models' | 'activeModelId' | 'activeTextureId' | 'highlightedArea' | 'correctArea'> & {
    initialSelected: ViewerArea | null;
  },
  latestRef: RefObject<Pick<ViewerSettings, 'onAreaSelect'>>,
) {
  const [unmatchedPick, setUnmatchedPick] = useState(false);

  // #243: switching to another texture drops a selection of the previous texture's areas (a host without a texture
  // switch, `activeTextureId` absent, never switches). The own state is adjusted while rendering.
  const [shownTexture, setShownTexture] = useState(activeTextureId);
  const { selected, setSelected, current } = useAreaSelection({
    activeModelId,
    highlightedArea,
    initial: initialSelected,
    onModelSwitch: () => setUnmatchedPick(false),
  });
  if (shownTexture !== activeTextureId) {
    setShownTexture(activeTextureId);
    setUnmatchedPick(false);
    // Kept in the own look of a model without a main texture (#617), which offers every area.
    const shownSwitch = offeringTexture(
      models.find((m) => m.id === activeModelId),
      activeTextureId,
    );
    if (shownSwitch !== undefined && selected && selected.textureId !== shownSwitch) setSelected(null);
  }

  /** The highlight (the selected and the correct area) that could not be drawn; the model is as it was. */
  const [failedHighlight, setFailedHighlight] = useState<string | null>(null);
  // Said of one highlight: another one is tried anew.
  const highlightKey = [current?.textureId, current?.color, correctArea?.textureId, correctArea?.color].join(':');
  const [triedKey, setTriedKey] = useState(highlightKey);
  if (triedKey !== highlightKey) {
    setTriedKey(highlightKey);
    setFailedHighlight(null);
  }

  /** A highlight requested from outside for a model that is not active yet (#48). */
  const pendingRef = useRef<HighlightRequest | null>(null);
  /** Draws an area again if it could not be drawn; `true` when it does. The controller sets it. */
  const retryRef = useRef<((area: ViewerArea) => boolean) | null>(null);

  const selectArea = useCallback(
    (area: ViewerArea | null, pick?: AreaPick) => {
      pendingRef.current = null;
      setSelected(area);
      if (area && retryRef.current?.(area)) setFailedHighlight(null);
      setUnmatchedPick(!area && !!pick);
      latestRef.current.onAreaSelect?.(area, pick);
    },
    [latestRef, setSelected],
  );

  return {
    selected,
    setSelected,
    highlight: current,
    unmatchedPick,
    setUnmatchedPick,
    highlightFailed: failedHighlight === highlightKey,
    setFailedHighlight,
    selectArea,
    pendingRef,
    retryRef,
  };
}

/** The host hears of a selection the viewer dropped, after the commit: another model, another texture. */
export function useSelectionDrops(
  {
    models,
    activeModelId,
    activeTextureId,
    highlightedArea,
    onAreaSelect,
  }: Pick<ViewerSettings, 'models' | 'activeModelId' | 'activeTextureId' | 'highlightedArea' | 'onAreaSelect'>,
  {
    selected,
    setSelected,
    highlight,
    pendingRef,
  }: Pick<ReturnType<typeof useSceneSelection>, 'selected' | 'setSelected' | 'highlight' | 'pendingRef'>,
  latestRef: RefObject<Pick<ViewerSettings, 'models' | 'activeModelId' | 'onAreaSelect'>>,
) {
  useDropForGood(
    activeModelId,
    offeringTexture(
      models.find((m) => m.id === activeModelId),
      activeTextureId,
    ),
    setSelected,
  );
  const committedModelRef = useRef(activeModelId);
  const committedOwnRef = useRef<ViewerArea | null>(null);
  useLayoutEffect(() => {
    const dropped = committedModelRef.current !== activeModelId && committedOwnRef.current;
    committedModelRef.current = activeModelId;
    committedOwnRef.current = highlightedArea === undefined ? selected : null;
    if (dropped) onAreaSelect?.(null);
  });

  // From the highlight the viewer had before the switch.
  const committedHighlightRef = useRef(highlight);
  const committedTextureRef = useRef(activeTextureId);
  useEffect(() => {
    const before = committedHighlightRef.current;
    committedHighlightRef.current = highlight;
    if (committedTextureRef.current === activeTextureId) return;
    committedTextureRef.current = activeTextureId;
    const shownSwitch = offeringTexture(
      latestRef.current.models.find((m) => m.id === latestRef.current.activeModelId),
      activeTextureId,
    );
    if (shownSwitch !== undefined && before && before.textureId !== shownSwitch) {
      pendingRef.current = null;
      latestRef.current.onAreaSelect?.(null);
    }
  }, [activeTextureId, highlight, latestRef, pendingRef]);
}
