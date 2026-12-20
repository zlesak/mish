import type { HighlightBase, PartsTextureMode } from '../scene/types';
import type { AreaLabels, ViewerArea } from './areas';
import type { TextureChoice } from './TextureList';

/** Key of the remembered choice (#455, MOD-035): `over-main`, or `as-is`; absent or unreadable = `as-is`. */
export const PARTS_TEXTURE_STORAGE_KEY = 'mish.viewer.parts-texture';

/** The remembered choice; without storage (private window, blocked) the default, `as-is`. */
export function readPartsTexturePreference(): PartsTextureMode {
  try {
    return window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY) === 'over-main' ? 'over-main' : 'as-is';
  } catch (error) {
    console.warn('@mish/3d-viewer: parts-texture', error);
    return 'as-is';
  }
}

export function writePartsTexturePreference(mode: PartsTextureMode): void {
  try {
    window.localStorage.setItem(PARTS_TEXTURE_STORAGE_KEY, mode);
  } catch (error) {
    // No storage: the choice holds for this visit only.
    console.warn('@mish/3d-viewer: parts-texture', error);
  }
}

/**
 * The choice is offered where the user switches between the main texture and areas textures (the models detail) and
 * never in a quiz (MOD-035): a quiz names its areas by letters or draws the question's own texture, and the main
 * texture under it is not the question's to show. Over the main texture an areas texture is un-mixed to the colours of
 * its CSV, so without any area (no CSV) it is not offered either. The remembered choice does not apply where it is not
 * offered.
 */
export const partsTextureAllowed = (props: {
  areaLabels?: AreaLabels;
  highlightOn?: HighlightBase;
  textures?: readonly TextureChoice[];
  onTextureChange?: unknown;
  areas?: readonly ViewerArea[];
}): boolean =>
  props.areaLabels !== 'letters' &&
  !!props.areas?.length &&
  props.highlightOn !== 'shown' &&
  !!props.onTextureChange &&
  !!props.textures?.some((texture) => texture.id === null) &&
  !!props.textures?.some((texture) => texture.id !== null);
