// The draft of the chapter editor on its own (#552): what each action of the teacher does to it.
import { describe, expect, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import {
  chapterDraftReducer as reduce,
  draftChanged,
  droppedAreas,
  startDraft,
  undoPlan,
  type ChapterDraft,
  type ChapterDraftAction,
  type ChapterDraftBody,
} from '../../src/editor/chapterDraft';

const h1 = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 1 as const } });
const content: ChapterContent = { blocks: [h1('s1', 'Hlavice'), h1('s2', 'Tělo')] };
const rows = [{ id: 's1' }, { id: 's2' }];
const held = { textureId: 't', areaId: 'a' };
const start: ChapterDraftBody = {
  name: 'Femur',
  description: '',
  mainModelId: 'femur',
  subModels: { s2: 'femur' },
  mainAreas: { '': held, s1: held, s2: held },
  content,
};
const fresh = () => startDraft({ start, restored: undefined });
const areaName = (modelId: string, textureId: string, areaId: string) => `${modelId}/${textureId}/${areaId}`;
const run = (draft: ChapterDraft, ...actions: ChapterDraftAction[]) => actions.reduce(reduce, draft);
const main = (modelId: string) => ({ type: 'mainModelChosen', modelId, areaName }) as const;
const sub = (headingId: string, modelId: string) =>
  ({ type: 'subchapterModelChosen', headingId, modelId, areaName }) as const;
const undo = { type: 'modelChangeUndone', rows, areaName } as const;
const lost = (draft: ChapterDraft) =>
  Object.entries(draft.mainAreas)
    .filter(([, area]) => area.dropped)
    .map(([key]) => key)
    .sort();

describe('the start of the draft', () => {
  it('is the stored chapter and counts as unchanged', () => {
    const draft = fresh();
    expect(draft).toMatchObject({ name: 'Femur', mainModelId: 'femur', raw: content, contentChanged: false });
    expect(draft.knownTitles).toEqual({ s1: 'Hlavice', s2: 'Tělo' });
    expect(draftChanged(draft, start)).toBe(false);
  });

  it('a restored local draft counts as changed; without a main model it stays without, without areas it keeps them', () => {
    const restored: ChapterDraftBody = {
      name: 'Rozepsaná',
      description: 'popis',
      mainModelId: null,
      subModels: {},
      content: { blocks: [] },
    };
    const draft = startDraft({ start, restored });
    expect(draft).toMatchObject({ name: 'Rozepsaná', description: 'popis', mainModelId: null, subModels: {} });
    expect(draft.mainAreas).toBe(start.mainAreas);
    expect(draft.contentChanged).toBe(true);
  });
});

describe('typing', () => {
  it('a name and a description typed and taken back leave nothing changed', () => {
    for (const [type, key] of [
      ['nameTyped', 'name'],
      ['descriptionTyped', 'description'],
    ] as const) {
      const typed = reduce(fresh(), { type, [key]: 'jiné' } as ChapterDraftAction);
      expect(draftChanged(typed, start)).toBe(true);
      const back = reduce(typed, { type, [key]: start[key] } as ChapterDraftAction);
      expect(draftChanged(back, start)).toBe(false);
    }
  });

  it('content once changed stays changed; the titles of deleted headings are remembered', () => {
    const next: ChapterContent = { blocks: [h1('s1', 'Jiná')] };
    const typed = reduce(fresh(), { type: 'contentTyped', content: next, changed: true });
    expect(typed.raw).toBe(next);
    expect(typed.knownTitles).toEqual({ s1: 'Jiná', s2: 'Tělo' });
    const back = reduce(typed, { type: 'contentTyped', content, changed: false });
    expect(back.contentChanged).toBe(true);
  });

  it('a change on its way, or an older create found, makes it changed; reading the document does not', () => {
    expect(reduce(fresh(), { type: 'typingStarted' }).contentChanged).toBe(true);
    expect(reduce(fresh(), { type: 'olderCreateFound' }).contentChanged).toBe(true);
    const read = reduce(fresh(), { type: 'contentRead', content: { blocks: [] } });
    expect(read).toMatchObject({ raw: { blocks: [] }, contentChanged: false });
  });

  it('an action that changes nothing returns the same draft', () => {
    const draft = fresh();
    for (const action of [
      { type: 'nameTyped', name: 'Femur' },
      { type: 'descriptionTyped', description: '' },
      { type: 'contentTyped', content, changed: false },
      { type: 'contentRead', content },
      undo,
    ] as const)
      expect(reduce(draft, action), action.type).toBe(draft);
  });
});

describe('a change of model (CH-050)', () => {
  it('the default model keeps out the areas of the rows that show it, not of a row with its own', () => {
    const draft = reduce(fresh(), main('tibia'));
    expect(lost(draft)).toEqual(['', 's1']);
    expect(draft.mainAreas['s1']!.dropped).toEqual({
      modelId: 'femur',
      own: false,
      to: undefined,
      at: 1,
      name: 'femur/t/a',
    });
  });

  it('an area comes back with its model; a later drop is ordered after the earlier one', () => {
    const draft = run(fresh(), main('tibia'), sub('s2', 'tibia'));
    expect(draft.mainAreas['s2']!.dropped).toMatchObject({ own: true, to: 'tibia', at: 2 });
    expect(lost(run(draft, main('femur')))).toEqual(['s2']);
  });

  it('a removed subchapter model keeps its area out only when the default one differs', () => {
    const removed = { type: 'subchapterModelRemoved', headingId: 's2', areaName } as const;
    // Its own model is the default one: the area stays.
    const same = reduce(fresh(), removed);
    expect(same.subModels).toEqual({});
    expect(lost(same)).toEqual([]);
    // Its own model differs: the area was that model's.
    const other = reduce(startDraft({ start: { ...start, subModels: { s2: 'tibia' } }, restored: undefined }), removed);
    expect(lost(other)).toEqual(['s2']);
    expect(other.mainAreas['s2']!.dropped).toMatchObject({ modelId: 'tibia', own: true, to: undefined });
  });

  it('another default model alone is a change of the draft, with no area to lose', () => {
    const bare = { ...start, mainAreas: {} };
    const draft = reduce(startDraft({ start: bare, restored: undefined }), main('tibia'));
    expect(draft.subModels).toBe(bare.subModels);
    expect(draftChanged(draft, bare)).toBe(true);
  });

  it('the introduction is listed without any heading, and its area comes back', () => {
    const bare = { ...start, subModels: {}, mainAreas: { '': held } };
    const draft = reduce(startDraft({ start: bare, restored: undefined }), main('tibia'));
    expect(droppedAreas(draft.mainAreas, [])).toMatchObject([{ key: '' }]);
    expect(undoPlan(draft, [])).toMatchObject({ back: '', mainModelId: 'femur' });
  });

  it('"Vrátit zpět" brings the models and the areas back to where they were', () => {
    const draft = run(fresh(), main('tibia'), sub('s2', 'tibia'), undo);
    expect(draft).toMatchObject({ mainModelId: 'femur', subModels: { s2: 'femur' } });
    expect(lost(draft)).toEqual([]);
    expect(draftChanged(draft, start)).toBe(false);
  });

  it('there is nothing to undo for an area of a deleted heading only', () => {
    const draft = reduce(fresh(), sub('s2', 'tibia'));
    expect(undoPlan(draft, [{ id: 's1' }])).toBeUndefined();
    expect(undoPlan(draft, rows)?.back).toBe('s2');
  });
});

describe('main areas and a save', () => {
  it('an area is chosen (replacing a kept out one) and removed', () => {
    const chosen = run(fresh(), main('tibia'), { type: 'mainAreaChosen', key: 's1', area: { ...held, modelId: 'x' } });
    expect(chosen.mainAreas['s1']).toEqual(held);
    expect(reduce(chosen, { type: 'mainAreaRemoved', key: 's1' }).mainAreas).not.toHaveProperty('s1');
  });

  it('after a save the editor stays on: what it kept out is gone, what was kept out since stays', () => {
    const saving = reduce(fresh(), sub('s2', 'tibia'));
    const forgotten = new Set([saving.mainAreas['s2']!.dropped]);
    const later = reduce(saving, main('ulna'));
    const stayed = reduce(later, { type: 'savedAndStayed', editedSince: false, forgotten, sent: saving });
    expect(stayed.mainAreas).not.toHaveProperty('s2');
    expect(lost(stayed)).toEqual(['', 's1']);
    expect(stayed.contentChanged).toBe(false);
  });

  it('after a save that left an area out, the fields are as stored', () => {
    const saving = reduce(fresh(), sub('s2', 'tibia'));
    const forgotten = new Set([saving.mainAreas['s2']!.dropped]);
    const stayed = reduce(saving, { type: 'savedAndStayed', editedSince: false, forgotten, sent: saving });
    expect(draftChanged(stayed, start)).toBe(false);
  });

  it('after a save the content is unsaved exactly when it was edited meanwhile', () => {
    const typed = reduce(fresh(), { type: 'typingStarted' });
    for (const editedSince of [true, false])
      expect(
        reduce(typed, { type: 'savedAndStayed', editedSince, forgotten: new Set(), sent: typed }).contentChanged,
      ).toBe(editedSince);
  });
});
