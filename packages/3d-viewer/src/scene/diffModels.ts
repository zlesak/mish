import type { ViewerModel } from './ViewerController';

/** One thing to do to bring the scene to the host's models; carried out in the order given. */
export type ModelStep =
  /** The model on screen is left for another one. */
  | { do: 'leave'; modelId: string }
  | { do: 'remove'; modelId: string }
  | { do: 'register'; model: ViewerModel }
  /** A texture file (`''` = main) the model does not have yet; `now`: it is on screen. */
  | { do: 'want'; modelId: string; textureId: string; url: string; now: boolean }
  /** `''` = main. */
  | { do: 'dropTexture'; modelId: string; textureId: string }
  | { do: 'showMainTexture'; modelId: string }
  /** The textures of a model being opened that are still missing, as the steps before have left them. */
  | { do: 'loadMissing'; modelId: string };

export interface ModelsState {
  /** The models registered, in the order they are removed in. */
  known: ReadonlyMap<string, ViewerModel>;
  shownModelId: string | null;
  shownTextureId: string | null;
  /** A highlight is on screen. */
  lit: boolean;
  /** Models whose loading was cancelled. */
  cancelled: Pick<ReadonlySet<string>, 'has'>;
}

export interface ModelsWish {
  models: readonly ViewerModel[];
  activeModelId: string | null;
}

export interface ModelsPlan {
  steps: ModelStep[];
  /** The textures of the model on screen that a new file takes the place of (`''` = main). */
  replaced: ReadonlySet<string>;
  /** The texture taken as shown once the steps are done: `null` when it is to be asked for again. */
  shownTextureId: string | null;
  /** The model the selection is about, and whether it is to be shown; `null`: there is none. */
  active: { modelId: string; show: boolean } | null;
}

/** What the steps for one model's textures read and change. */
interface Textures {
  steps: ModelStep[];
  replaced: Set<string>;
  shownTextureId: string | null;
  lit: boolean;
}

interface Place {
  active: boolean;
  /** Another model is asked for than the one shown. */
  switched: boolean;
  onScreen: boolean;
}

const sameFile = (a: ViewerModel, b: ViewerModel) => a.url === b.url && (a.version ?? null) === (b.version ?? null);

const sameTextures = (a: ViewerModel['textures'] = [], b: ViewerModel['textures'] = []) =>
  a.length === b.length && a.every((t, i) => t.id === b[i]?.id && t.url === b[i]?.url);

function mainTextureSteps(previous: ViewerModel, model: ViewerModel, place: Place, textures: Textures): void {
  const url = model.mainTextureUrl;
  if ((previous.mainTextureUrl ?? null) === (url ?? null)) return;
  const modelId = model.id;
  // A new one takes the old one's place when it arrives, so the model keeps its picture until then.
  if (url) textures.steps.push({ do: 'want', modelId, textureId: '', url, now: place.active });
  else textures.steps.push({ do: 'dropTexture', modelId, textureId: '' });
  if (!place.onScreen) return;
  // A highlight stays on screen until it is drawn over the new one (#805).
  if (!url || !textures.lit) {
    textures.steps.push({ do: 'showMainTexture', modelId });
    // The selection is asked for again once the new one is there.
    textures.shownTextureId = null;
    textures.lit = false;
  }
  // A highlight is drawn over it (#787).
  textures.replaced.add('');
}

function otherTextureSteps(previous: ViewerModel, model: ViewerModel, place: Place, textures: Textures): void {
  if (sameTextures(previous.textures, model.textures)) return;
  const nextIds = new Map((model.textures ?? []).map((t) => [t.id, t.url]));
  for (const t of previous.textures ?? []) {
    if (nextIds.get(t.id) === t.url) continue;
    // On screen, the new file takes the old one's place when it arrives, so the old one stays until then (#805).
    const stays = place.active && !place.switched && nextIds.has(t.id);
    if (!stays) textures.steps.push({ do: 'dropTexture', modelId: model.id, textureId: t.id });
    // A new file under the same id is highlighted again (#787).
    if (nextIds.has(t.id) && place.onScreen) {
      textures.replaced.add(t.id);
      // Chosen again once the new one is there: a failed one before it left the main texture on screen (#805).
      if (textures.shownTextureId === t.id && !textures.lit) textures.shownTextureId = null;
    }
  }
  const prevIds = new Map((previous.textures ?? []).map((t) => [t.id, t.url]));
  for (const t of model.textures ?? []) {
    if (prevIds.get(t.id) === t.url) continue;
    textures.steps.push({ do: 'want', modelId: model.id, textureId: t.id, url: t.url, now: place.active });
  }
}

/** A model that was not registered: its file and every texture. */
function registerSteps(model: ViewerModel, now: boolean, steps: ModelStep[]): void {
  const modelId = model.id;
  steps.push({ do: 'register', model });
  if (model.mainTextureUrl) steps.push({ do: 'want', modelId, textureId: '', url: model.mainTextureUrl, now });
  for (const t of model.textures ?? []) steps.push({ do: 'want', modelId, textureId: t.id, url: t.url, now });
}

/**
 * How the scene gets from the registered models to the host's: removed and replaced models are removed, new ones
 * registered, changed textures asked for, and the model on screen is left when another one is chosen.
 */
export function diffModels(state: ModelsState, { models, activeModelId }: ModelsWish): ModelsPlan {
  const textures: Textures = {
    steps: [],
    replaced: new Set(),
    shownTextureId: state.shownTextureId,
    lit: state.lit,
  };
  const { steps } = textures;
  const next = new Map(models.map((m) => [m.id, m]));
  const known = new Map(state.known);
  // Asking for another model ends the cancel: the cancelled ones are loaded from the start.
  const switched = activeModelId !== state.shownModelId;
  if (switched && state.shownModelId) steps.push({ do: 'leave', modelId: state.shownModelId });

  for (const [id, previous] of state.known) {
    const model = next.get(id);
    if (model && sameFile(previous, model) && !(switched && state.cancelled.has(id))) continue;
    steps.push({ do: 'remove', modelId: id });
    known.delete(id);
  }

  let addedBack = false;
  for (const model of models) {
    const previous = known.get(model.id);
    const active = model.id === activeModelId;
    const onScreen = model.id === state.shownModelId;
    if (!previous) {
      registerSteps(model, active, steps);
      // A model added back under the id on screen (removed in this or an earlier update) must be shown again.
      if (onScreen) addedBack = true;
    } else {
      const place = { active, switched, onScreen };
      mainTextureSteps(previous, model, place, textures);
      otherTextureSteps(previous, model, place, textures);
      if (switched && active) steps.push({ do: 'loadMissing', modelId: model.id });
    }
    known.set(model.id, model);
  }

  const active =
    activeModelId && next.has(activeModelId) ? { modelId: activeModelId, show: addedBack || switched } : null;
  return { steps, replaced: textures.replaced, shownTextureId: textures.shownTextureId, active };
}
