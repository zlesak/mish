import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { ViewerController, ViewerModel } from '../scene/ViewerController';
import { calloutsAllowed, readCalloutsPreference, writeCalloutsPreference } from './AreaCallouts';
import { calloutAreas, type AreaLabels, type ViewerArea } from './areas';
import { canvasShortcuts } from './stageShortcuts';
import type { ViewerSettings } from './viewerProps';

/** #286 callouts (MOD-024): which areas get one, whether they are on, and the key L on the canvas. */
export function useCallouts({
  areas,
  areaCallouts,
  areaLabels,
  highlightOn,
  activeTextureId,
  activeEntry,
  showsModel,
  controller,
  canvasRef,
}: {
  areas: readonly ViewerArea[];
  areaCallouts: boolean | undefined;
  areaLabels: AreaLabels;
  highlightOn: NonNullable<ViewerSettings['highlightOn']>;
  activeTextureId: string | null | undefined;
  activeEntry: ViewerModel | undefined;
  /** Nothing to call out on a model that is not there or failed to show. */
  showsModel: boolean;
  controller: ViewerController | null;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
  // Never in a quiz – `calloutsAllowed` is the one gate, and the layer is not even mounted without it, so nothing is
  // computed, drawn, or offered (button, key, hint).
  const allowed = calloutsAllowed({ areaCallouts, areaLabels, highlightOn });
  // As `offeringTexture`, written out: the compiler keeps the memo below only for a plain value.
  const ownLook = activeTextureId === null && !!activeEntry && !activeEntry.mainTextureUrl;
  const offeredTexture = ownLook ? undefined : activeTextureId;
  const list = useMemo(() => (allowed ? calloutAreas(areas, offeredTexture) : []), [allowed, areas, offeredTexture]);
  const available = allowed && list.length > 0 && showsModel;
  const [on, setOn] = useState(readCalloutsPreference);
  const toggle = () => {
    const next = !on;
    setOn(next);
    writeCalloutsPreference(next);
  };
  useEffect(() => {
    canvasRef.current?.setAttribute('aria-keyshortcuts', canvasShortcuts(available));
  }, [available, controller, canvasRef]);
  return { list, offeredTexture, available, on, toggle };
}
