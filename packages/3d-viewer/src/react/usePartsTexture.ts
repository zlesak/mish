import { useCallback, useEffect, useRef, useState } from 'react';
import type { PartsTextureMode } from '../scene/types';
import type { ViewerController } from '../scene/ViewerController';
import type { ViewerArea } from './areas';
import { readPartsTexturePreference, writePartsTexturePreference } from './partsTexture';

/** #455: one areas texture of one model with the colours of its CSV (an edited CSV is another key). */
const partsKey = (modelId: string, textureId: string, palette: readonly string[]) =>
  `${modelId}\n${textureId}\n${String(palette)}`;

/**
 * #455: how areas textures are shown (MOD-035), remembered in the browser, and what the scene could not do. Without
 * effects: the scene reports into it from the start, the controller hears of the mode in `usePartsTextureSync`.
 */
export function usePartsTexture() {
  const [mode, setMode] = useState<PartsTextureMode>(readPartsTexturePreference);
  /** Over the main texture could not be shown at all this time (a shader error, code not loaded): until chosen again. */
  const [failed, setFailed] = useState(false);
  /** The areas textures (model, texture) whose CSV does not describe them, found by the keying, for this visit. */
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(() => new Set());
  /** A scene starts "as-is": it hears of the mode only once it is something else (or was). */
  const sentRef = useRef(false);

  const change = useCallback((next: PartsTextureMode) => {
    setMode(next);
    setFailed(false);
    writePartsTexturePreference(next);
  }, []);
  // Over the main texture could not be shown: the choice says what the scene shows and why (the stored one stays for
  // the next visit).
  const onAsIs = useCallback(() => {
    setMode('as-is');
    setFailed(true);
  }, []);
  // One areas texture cannot be shown over the main one: it alone shows as it is, the choice stays.
  const onUnavailable = useCallback(
    (modelId: string, textureId: string, palette: readonly string[]) =>
      setUnavailable((known) => {
        const key = partsKey(modelId, textureId, palette);
        return known.has(key) ? known : new Set(known).add(key);
      }),
    [],
  );
  /** A new scene: nothing learnt from the old one. */
  const forget = useCallback(() => {
    setFailed(false);
    setMode(readPartsTexturePreference());
    setUnavailable(new Set());
    sentRef.current = false;
  }, []);

  return { mode, failed, unavailable, sentRef, change, onAsIs, onUnavailable, forget };
}

/** Tells the controller the mode of the scene and says what "Vzhled" shows. */
export function usePartsTextureSync(
  parts: ReturnType<typeof usePartsTexture>,
  {
    controller,
    allowed,
    areas,
    activeModelId,
    activeTextureId,
  }: {
    controller: ViewerController | null;
    /** Where it is not offered the scene shows areas textures as they are, whatever was remembered. */
    allowed: boolean;
    areas: readonly ViewerArea[];
    activeModelId: string | null;
    activeTextureId: string | null;
  },
) {
  const { mode, failed, unavailable, sentRef } = parts;
  // The shown areas texture cannot be shown over the main one: no area of it (no CSV), or its CSV does not describe it.
  // Its choice is "as it is", the other one disabled with a note; another texture shows the remembered choice again.
  const colours = areas.filter((area) => area.textureId === activeTextureId).map((area) => area.color);
  const here =
    activeTextureId === null ||
    (colours.length > 0 && !unavailable.has(partsKey(activeModelId ?? '', activeTextureId, colours)));
  const shownMode: PartsTextureMode = here ? mode : 'as-is';
  const note = !here ? ('texture' as const) : failed ? ('failed' as const) : null;
  const sceneMode = allowed ? mode : 'as-is';
  useEffect(() => {
    if (!controller || (sceneMode === 'as-is' && !sentRef.current)) return;
    sentRef.current = true;
    controller.setPartsTextureMode(sceneMode);
  }, [controller, sceneMode, sentRef]);
  return { shownMode, note };
}
