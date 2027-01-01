import type { HighlightBase } from './types';
import type { ViewerModel, ViewerSelection } from './ViewerController';

type Area = { textureId: string; color: string };

export interface SelectionState {
  /** The model on screen, or being shown. */
  modelId: string;
  /** What was asked of that model before. */
  shown: ViewerSelection;
  models: ReadonlyMap<string, ViewerModel>;
  /** A highlight was on screen before the models changed. */
  wasLit: boolean;
  /** The textures of the model that a new file takes the place of (`''` = main). */
  replaced: ReadonlySet<string>;
  /** The texture files of the model whose load was cancelled or failed, by texture id (`''` = main). */
  stalled: ReadonlyMap<string, string>;
}

export interface SelectionPlan {
  /** What is taken as shown from now on; `correctArea` is also part of every later highlight. */
  shown: ViewerSelection & { highlight: Area | null; correctArea: Area | null };
  highlightOn: HighlightBase;
  /** A file to ask for again, before the scene is touched. */
  reload: { textureId: string; url: string } | null;
  act:
    | { do: 'draw'; textureId: string | null; color: string | null; keepView: boolean }
    | { do: 'switch'; textureId: string | null }
    | null;
}

const sameArea = (a: Area | null | undefined, b: Area | null | undefined) =>
  a?.textureId === b?.textureId && a?.color === b?.color;

/**
 * #476: an area whose mask texture belongs to another model (a selection kept over a model switch) is no area of this
 * one: the scene is not asked for it, which would log "Mask texture not found". A texture no model declares still
 * goes to the scene, which reports it.
 */
function onModel(state: SelectionState, area: Area | null | undefined): Area | null {
  const has = (model?: ViewerModel) => !!model?.textures?.some((t) => t.id === area?.textureId);
  return area && (has(state.models.get(state.modelId)) || ![...state.models.values()].some(has)) ? area : null;
}

/** What is asked differs from what is shown. */
function changesOf(before: ViewerSelection, shown: SelectionPlan['shown']) {
  const highlight = before.highlight ?? null;
  const correct = before.correctArea ?? null;
  return {
    highlight: !sameArea(shown.highlight, highlight),
    correct: !sameArea(shown.correctArea, correct),
    texture: (shown.textureId ?? null) !== (before.textureId ?? null),
    gone: (!shown.highlight && !!highlight) || (!shown.correctArea && !!correct),
  };
}

/**
 * Without a main texture the area is drawn on its areas texture or on the file's own look: a switch between the two
 * draws it again (#617). Another texture is shown as it is.
 */
function movesArea(state: SelectionState, { textureId, highlight }: SelectionPlan['shown']): boolean {
  if (!highlight || state.models.get(state.modelId)?.mainTextureUrl) return false;
  return textureId === null || textureId === highlight.textureId;
}

/** A new file of what an area is drawn on, or of its colours, draws it again (#787). */
function fromNewFile({ wasLit, replaced }: SelectionState, areas: (Area | null)[]): boolean {
  return wasLit && areas.some((area) => !!area && (replaced.has('') || replaced.has(area.textureId)));
}

/** What to do with the areas and the texture of the model on screen. */
function planAct(state: SelectionState, shown: SelectionPlan['shown']): SelectionPlan['act'] {
  const { textureId = null, highlight, correctArea: correct } = shown;
  const changed = changesOf(state.shown, shown);
  const redraw = changed.texture && movesArea(state, shown);
  const refreshed = fromNewFile(state, [highlight, correct]);
  const asked = (highlight && changed.highlight) || (correct && (changed.correct || changed.highlight));

  if (redraw || refreshed || asked) {
    // The same area again: the camera stays where the user has it.
    const keepView = !changed.highlight && (redraw || (refreshed && !changed.correct));
    return { do: 'draw', textureId: highlight?.textureId ?? null, color: highlight?.color ?? null, keepView };
  }
  return changed.gone || changed.texture ? { do: 'switch', textureId } : null;
}

export function planSelection(state: SelectionState, selection: ViewerSelection): SelectionPlan {
  const textureId = selection.textureId ?? null;
  const shown = {
    activeModelId: state.modelId,
    textureId,
    highlight: onModel(state, selection.highlight),
    correctArea: onModel(state, selection.correctArea),
  };
  // A texture whose load was cancelled or failed is asked for again when it is chosen again (#805, #808).
  const url = textureId !== (state.shown.textureId ?? null) ? state.stalled.get(textureId ?? '') : undefined;
  return {
    shown,
    highlightOn: selection.highlightOn ?? 'main',
    reload: url === undefined ? null : { textureId: textureId ?? '', url },
    act: planAct(state, shown),
  };
}
