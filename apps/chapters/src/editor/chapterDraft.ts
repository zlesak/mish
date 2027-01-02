// The draft of the chapter editor (#552): what the teacher edits, and what each of their actions does to it. Pure, so it
// is tested without React; useChapterDraft joins it with the refs and effects.
import { sameContent } from '@mish/api-client';
import type { AreaRef, ChapterContent } from '@mish/content';
import { subchapterTitles, type HeldArea, type MainAreas } from './findings';

/** What the local draft keeps of the editor (R57): the fields the teacher edits, in the form the editor holds them. */
export interface ChapterDraftBody {
  name: string;
  description: string;
  mainModelId: string | null;
  subModels: Record<string, string>;
  /** Missing in a draft stored before the field: the chapter's own are kept. */
  mainAreas?: MainAreas;
  content: ChapterContent;
}

/** The fields a save sent, as the form held them then. */
export type SentFields = Pick<ChapterDraft, 'name' | 'description' | 'mainModelId' | 'subModels' | 'mainAreas'>;

export interface ChapterDraft {
  name: string;
  description: string;
  mainModelId: string | null;
  subModels: Record<string, string>;
  /** With the areas a change of model keeps out (`dropped`, CH-050). */
  mainAreas: MainAreas;
  /** The document as the rich-text editor last gave it. */
  raw: ChapterContent;
  /** The document is not the stored one: it was changed, a change is on its way, or it was restored. */
  contentChanged: boolean;
  /** Titles of the subchapters seen (block id → text), so a deleted heading's model warning can still name it. */
  knownTitles: Record<string, string>;
  /** Set by a save that left the editor open: what the fields are compared with from then on. */
  sent?: SentFields;
}

/** The name an area has now, kept with an area a change of model takes away. */
export type AreaName = (modelId: string, textureId: string, areaId: string) => string;

export type ChapterDraftAction =
  | { type: 'nameTyped'; name: string }
  | { type: 'descriptionTyped'; description: string }
  /** The editor reported a document; `changed`: it is not the one it started from. */
  | { type: 'contentTyped'; content: ChapterContent; changed: boolean }
  /** The editor has a change it has not reported yet. */
  | { type: 'typingStarted' }
  /** A save or the preview asked the editor for the freshest document. */
  | { type: 'contentRead'; content: ChapterContent }
  | { type: 'mainModelChosen'; modelId: string; areaName: AreaName }
  | { type: 'subchapterModelChosen'; headingId: string; modelId: string; areaName: AreaName }
  | { type: 'subchapterModelRemoved'; headingId: string; areaName: AreaName }
  /** "Vrátit zpět"; `rows`: the headings the document has, the only ones an area can come back to. */
  | { type: 'modelChangeUndone'; rows: readonly { id: string }[]; areaName: AreaName }
  | { type: 'mainAreaChosen'; key: string; area: AreaRef }
  | { type: 'mainAreaRemoved'; key: string }
  /** An earlier create without an answer made the chapter from older text: the form's text is not stored. */
  | { type: 'olderCreateFound' }
  /**
   * A save ended and the editor stays. `forgotten`: the drops that were kept out when the save started, so it left
   * their areas out for good.
   */
  | { type: 'savedAndStayed'; editedSince: boolean; forgotten: ReadonlySet<HeldArea['dropped']>; sent: SentFields };

/** The draft a form starts from: the stored chapter, or the restored local draft (which counts as changed). */
export function startDraft({
  start,
  restored,
}: {
  start: ChapterDraftBody;
  restored: ChapterDraftBody | undefined;
}): ChapterDraft {
  const content = restored?.content ?? start.content;
  return {
    name: restored?.name ?? start.name,
    description: restored?.description ?? start.description,
    // A restored draft without a main model stays without one.
    mainModelId: restored ? restored.mainModelId : start.mainModelId,
    subModels: restored?.subModels ?? start.subModels,
    mainAreas: restored?.mainAreas ?? start.mainAreas ?? {},
    raw: content,
    contentChanged: restored !== undefined,
    knownTitles: subchapterTitles(content),
  };
}

const sameModels = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/** The draft differs from what is stored (`start`). */
export const draftChanged = (draft: ChapterDraft, start: ChapterDraftBody): boolean => {
  // After a save that left the editor open: the fields as they were sent, not as the server keeps them (names trimmed,
  // the models of deleted headings left out).
  const stored = draft.sent ?? start;
  return (
    draft.contentChanged ||
    draft.name !== stored.name ||
    draft.description !== stored.description ||
    draft.mainModelId !== stored.mainModelId ||
    !sameModels(draft.subModels, stored.subModels) ||
    !sameContent(draft.mainAreas, stored.mainAreas)
  );
};

/** Areas of deleted headings are not listed: there is no row to give them back to. */
export const droppedAreas = (mainAreas: MainAreas, rows: readonly { id: string }[]) =>
  Object.entries(mainAreas).flatMap(([key, { dropped }]) =>
    dropped && (key === '' || rows.some((row) => row.id === key)) ? [{ key, dropped }] : [],
  );

/**
 * "Vrátit zpět": takes back the changes of model that cost the listed areas, and nothing else. A model chosen for a
 * subchapter since then stays. A subchapter that had no model of its own gets its area back through the default one,
 * which goes back to what it was at the first such drop. An area this cannot bring back stays listed; `back` is the
 * first row it does bring back, and none means there is nothing to offer.
 */
export function undoPlan(draft: ChapterDraft, rows: readonly { id: string }[]) {
  const listed = droppedAreas(draft.mainAreas, rows);
  // A Map: a heading id may be the name of an object member (`__proto__`).
  const own = new Map(Object.entries(draft.subModels));
  const untouched = listed.filter(({ key, dropped }) => own.get(key) === dropped.to);
  const byDefault = untouched.filter((a) => !a.dropped.own).sort((a, b) => a.dropped.at - b.dropped.at)[0];
  const main = byDefault?.dropped.modelId ?? draft.mainModelId;
  for (const { key, dropped } of untouched) {
    if (dropped.own) own.set(key, dropped.modelId);
    else if (dropped.modelId === main) own.delete(key);
  }
  const back = listed.find(({ key, dropped }) => (own.get(key) ?? main) === dropped.modelId)?.key;
  return back === undefined ? undefined : { back, mainModelId: main, subModels: Object.fromEntries(own) };
}

/**
 * A change of the default model or a subchapter's (CH-050): an area of a model no longer shown is kept out of the
 * chapter until its model is shown again, the row gets another one, or the chapter is saved.
 */
function changeModels(
  draft: ChapterDraft,
  nextMain: string | null,
  nextSub: Record<string, string>,
  areaName: AreaName,
): ChapterDraft {
  const { mainAreas, mainModelId, subModels } = draft;
  const shown = (key: string, main: string | null, own: Record<string, string>) =>
    Object.hasOwn(own, key) ? own[key]! : main;
  const at = 1 + Math.max(0, ...Object.values(mainAreas).map((area) => area.dropped?.at ?? 0));
  const next = Object.entries(mainAreas).map(([key, { textureId, areaId, dropped }]) => {
    const area = { textureId, areaId };
    const modelId = dropped?.modelId ?? shown(key, mainModelId, subModels);
    if (modelId === null || modelId === shown(key, nextMain, nextSub)) return [key, area] as const;
    const kept = dropped ?? {
      modelId,
      own: Object.hasOwn(subModels, key),
      to: Object.hasOwn(nextSub, key) ? nextSub[key] : undefined,
      at,
      name: areaName(modelId, textureId, areaId),
    };
    return [key, { ...area, dropped: kept }] as const;
  });
  return { ...draft, mainAreas: Object.fromEntries(next), mainModelId: nextMain, subModels: nextSub };
}

const withoutArea = (areas: MainAreas, key: string): MainAreas =>
  Object.fromEntries(Object.entries(areas).filter(([k]) => k !== key));

/**
 * An action that changes nothing returns the same draft, so nothing below the form is rendered anew. React may still run
 * the form itself once for it: whoever sends an action on every keystroke asks first (useChapterDraft, `startTyping`).
 */
export function chapterDraftReducer(draft: ChapterDraft, action: ChapterDraftAction): ChapterDraft {
  switch (action.type) {
    case 'nameTyped':
      return action.name === draft.name ? draft : { ...draft, name: action.name };
    case 'descriptionTyped':
      return action.description === draft.description ? draft : { ...draft, description: action.description };
    case 'contentTyped': {
      const titles = subchapterTitles(action.content);
      const seen = Object.entries(titles).every(([k, v]) => draft.knownTitles[k] === v);
      const contentChanged = draft.contentChanged || action.changed;
      if (action.content === draft.raw && seen && contentChanged === draft.contentChanged) return draft;
      const knownTitles = seen ? draft.knownTitles : { ...draft.knownTitles, ...titles };
      return { ...draft, raw: action.content, knownTitles, contentChanged };
    }
    case 'typingStarted':
      return draft.contentChanged ? draft : { ...draft, contentChanged: true };
    case 'contentRead':
      return action.content === draft.raw ? draft : { ...draft, raw: action.content };
    case 'mainModelChosen':
      return changeModels(draft, action.modelId, draft.subModels, action.areaName);
    case 'subchapterModelChosen': {
      const subModels = { ...draft.subModels, [action.headingId]: action.modelId };
      return changeModels(draft, draft.mainModelId, subModels, action.areaName);
    }
    case 'subchapterModelRemoved': {
      const subModels = { ...draft.subModels };
      delete subModels[action.headingId];
      return changeModels(draft, draft.mainModelId, subModels, action.areaName);
    }
    case 'modelChangeUndone': {
      const plan = undoPlan(draft, action.rows);
      return plan ? changeModels(draft, plan.mainModelId, plan.subModels, action.areaName) : draft;
    }
    case 'mainAreaChosen': {
      const { textureId, areaId } = action.area;
      const mainAreas = { ...withoutArea(draft.mainAreas, action.key), [action.key]: { textureId, areaId } };
      return { ...draft, mainAreas };
    }
    case 'mainAreaRemoved':
      return { ...draft, mainAreas: withoutArea(draft.mainAreas, action.key) };
    case 'olderCreateFound':
      return draft.contentChanged ? draft : { ...draft, contentChanged: true };
    case 'savedAndStayed': {
      const kept = (areas: MainAreas) =>
        Object.fromEntries(
          Object.entries(areas).filter(([, area]) => !(area.dropped && action.forgotten.has(area.dropped))),
        );
      const sent = { ...action.sent, mainAreas: kept(action.sent.mainAreas) };
      return { ...draft, sent, mainAreas: kept(draft.mainAreas), contentChanged: action.editedSince };
    }
  }
}
