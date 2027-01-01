// The reducer of the editor's draft (#553): what each thing the author does changes, and what it leaves alone.
import { describe, expect, it } from 'vitest';
import type { QuizWithAnswers } from '@mish/api-client/quizzes';
import type { EditorFinding } from '../../src/editor/check';
import { createQuestion, duplicate, toInput } from '../../src/editor/draft';
import { quizDraftReducer, startDraft, type QuizDraftAction, type QuizDraftState } from '../../src/editor/quizDraft';

const stored: QuizWithAnswers = {
  id: 'q1',
  name: 'Kosti',
  description: 'Popis',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  state: 'draft',
  version: 3,
  questionCount: 2,
  maxScore: 2,
  hasTextureQuestion: false,
  issues: [],
  questions: ['k1', 'k2'].map((questionId) => ({
    questionId,
    type: 'ORDERING' as const,
    questionText: questionId,
    points: 1,
    items: [
      { itemId: `${questionId}-a`, text: 'a' },
      { itemId: `${questionId}-b`, text: 'b' },
    ],
    key: { type: 'ORDERING' as const, correctOrder: [`${questionId}-a`, `${questionId}-b`] },
  })),
};
const refusal: EditorFinding = { pointer: '/name', code: 'X', params: {}, blocks: 'save', server: true };

const start = () => startDraft({ quiz: stored });
const after = (...actions: QuizDraftAction[]) => actions.reduce(quizDraftReducer, start());
const uids = (state: QuizDraftState) => state.draft.questions.map((q) => q.uid);
const texture = () => ({ ...createQuestion('TEXTURE_CLICK'), uid: 't1' });

describe('the start of the form', () => {
  it('#1021: a restored copy without a pass limit takes the stored one', () => {
    const { passPercent: _, ...old } = start().draft;
    const restored = old as QuizDraftState['draft'];
    expect(startDraft({ quiz: { ...stored, passPercent: 80 }, restored }).draft.passPercent).toBe('80');
  });

  it('opens at the name and the settings, with nothing to take back', () => {
    expect([startDraft({}).current, start().current, start().undo]).toEqual([null, null, null]);
    const restored = { ...start().draft, name: 'Rozepsaný' };
    const state = startDraft({ quiz: stored, restored });
    expect(state.current).toBeNull();
    expect(state.draft).toBe(restored);
    // What is stored stays the quiz's, so the restored edits count as unsaved.
    expect(state.initial.name).toBe('Kosti');
  });
});

describe('the questions', () => {
  it('adds a question at the end, chosen', () => {
    const question = createQuestion('OPEN_TEXT');
    const state = after({ type: 'questionAdded', question });
    expect(uids(state)).toEqual(['k1', 'k2', question.uid]);
    expect(state.current).toBe(question.uid);
  });

  it('puts a copy right after its question, chosen', () => {
    const copy = duplicate(start().draft.questions[0]!);
    const state = after({ type: 'questionDuplicated', index: 0, copy });
    expect(uids(state)).toEqual(['k1', copy.uid, 'k2']);
    expect(state.current).toBe(copy.uid);
  });

  it('removes, moves and replaces a question', () => {
    expect(uids(after({ type: 'questionRemoved', index: 0 }))).toEqual(['k2']);
    expect(uids(after({ type: 'questionMoved', from: 1, to: 0 }))).toEqual(['k2', 'k1']);
    const question = { ...start().draft.questions[1]!, text: 'Jiná' };
    expect(after({ type: 'questionChanged', uid: 'k2', question }).draft.questions.map((q) => q.text)).toEqual([
      'k1',
      'Jiná',
    ]);
  });

  it('takes the server’s findings back with any change of the draft, and with a press of a save button', () => {
    const changes: QuizDraftAction[] = [
      { type: 'basicsChanged', changes: { name: 'x' } },
      { type: 'questionChanged', uid: 'k1', question: start().draft.questions[0]! },
      { type: 'questionAdded', question: texture() },
      { type: 'questionRemoved', index: 0 },
      { type: 'questionDuplicated', index: 0, copy: texture() },
      { type: 'questionMoved', from: 0, to: 1 },
      { type: 'modelChosen', uid: 't1', model: { id: 'm1', name: 'Koule' } },
      { type: 'saveAsked' },
    ];
    const held: QuizDraftAction = { type: 'questionAdded', question: texture() };
    for (const change of changes)
      expect(after(held, { type: 'serverRefused', findings: [refusal] }, change).refused, change.type).toEqual([]);
    const kept: QuizDraftAction[] = [
      { type: 'shown', uid: 'k1' },
      { type: 'sceneToggled', uid: 'k1' },
    ];
    for (const action of kept)
      expect(after({ type: 'serverRefused', findings: [refusal] }, action).refused, action.type).toEqual([refusal]);
  });
});

describe('the chosen question and the way back (QZ-052)', () => {
  it('an added or copied question is chosen; of a removed chosen one its neighbour is', () => {
    const added = after({ type: 'questionAdded', question: texture() });
    expect(added.current).toBe('t1');
    expect(quizDraftReducer(added, { type: 'questionRemoved', index: 2 }).current).toBe('k2');
    const copy = { ...texture(), uid: 'c1' };
    expect(after({ type: 'questionDuplicated', index: 0, copy }).current).toBe('c1');
    const first = after({ type: 'shown', uid: 'k1' }, { type: 'questionRemoved', index: 0 });
    expect(first.current).toBe('k2');
    expect(quizDraftReducer(first, { type: 'questionRemoved', index: 0 }).current).toBeNull();
    // Another one than the chosen leaves the choice.
    expect(after({ type: 'shown', uid: 'k1' }, { type: 'questionRemoved', index: 1 }).current).toBe('k1');
    expect(after({ type: 'shown', uid: 'k1' }, { type: 'questionMoved', from: 0, to: 1 }).current).toBe('k1');
  });

  it('keeps the way back through typing, settings and the choice of a model, and keeps what was typed since', () => {
    const removed = after({ type: 'questionAdded', question: texture() }, { type: 'questionRemoved', index: 0 });
    const later = (
      [
        { type: 'basicsChanged', changes: { name: 'Jiný' } },
        { type: 'questionChanged', uid: 'k2', question: { ...removed.draft.questions[0]!, text: 'Dopsáno' } },
        { type: 'modelChosen', uid: 't1', model: { id: 'm9', name: 'Koule' } },
        { type: 'saveAsked' },
        { type: 'shown', uid: 'k2' },
      ] as const
    ).reduce(quizDraftReducer, removed);
    expect(later.undo).toBe(removed.undo);
    const back = quizDraftReducer(later, { type: 'undone' });
    expect([uids(back), back.current, back.undo]).toEqual([['k1', 'k2', 't1'], 'k1', null]);
    expect([back.draft.name, back.draft.questions[1]!.text]).toEqual(['Jiný', 'Dopsáno']);
  });

  it('takes back a move after typing too', () => {
    const moved = after(
      { type: 'questionMoved', from: 0, to: 1 },
      { type: 'basicsChanged', changes: { name: 'Jiný' } },
    );
    const back = quizDraftReducer(moved, { type: 'undone' });
    expect([uids(back), back.draft.name]).toEqual([['k1', 'k2'], 'Jiný']);
  });

  it('ends the way back with a save, an addition, a copy, and starts anew with a newer move or deletion', () => {
    const removed = after({ type: 'questionRemoved', index: 0 });
    const ends = (action: QuizDraftAction) => quizDraftReducer(removed, action).undo;
    const from = removed.draft;
    const sent = toInput(from);
    const saved = structuredClone({ ...stored, ...sent }) as QuizWithAnswers;
    expect(ends({ type: 'savedAndStayed', from, sent, saved })).toBeNull();
    expect(ends({ type: 'olderCreateFound', quiz: stored })).toBeNull();
    expect(ends({ type: 'questionAdded', question: texture() })).toBeNull();
    expect(ends({ type: 'questionDuplicated', index: 0, copy: { ...texture(), uid: 'c1' } })).toBeNull();
    const two = after({ type: 'questionAdded', question: texture() }, { type: 'questionRemoved', index: 0 });
    expect(quizDraftReducer(two, { type: 'questionMoved', from: 0, to: 1 }).undo).toMatchObject({ uid: 'k2' });
    expect(quizDraftReducer(two, { type: 'questionRemoved', index: 0 }).undo).toMatchObject({ index: 0 });
  });
});

describe('the 3D scenes', () => {
  it('keeps the two scenes opened last', () => {
    const toggle = (uid: string): QuizDraftAction => ({ type: 'sceneToggled', uid });
    expect(after(toggle('a'), toggle('b'), toggle('c')).scenes).toEqual(['b', 'c']);
    expect(after(toggle('a'), toggle('b'), toggle('a')).scenes).toEqual(['b']);
  });

  it('a chosen model empties the texture and the area, names itself and opens the scene', () => {
    const question = { ...texture(), modelId: 'old', textureId: 't', areaId: 'a' };
    const model = { id: 'm1', name: 'Koule' };
    const state = after({ type: 'questionAdded', question }, { type: 'modelChosen', uid: 't1', model });
    expect(state.draft.questions[2]).toMatchObject({ modelId: 'm1', textureId: '', areaId: '' });
    expect(state.pickedNames).toEqual({ m1: 'Koule' });
    expect(state.scenes).toEqual(['t1']);
    // Chosen again with its scene open: the order of the open scenes stays.
    const again = [
      { type: 'sceneToggled', uid: 'x' },
      { type: 'modelChosen', uid: 't1', model },
    ] as const;
    expect(again.reduce(quizDraftReducer, state).scenes).toEqual(['t1', 'x']);
  });
});

describe('a save', () => {
  it('that leaves the editor open: the sent draft is stored under the server’s ids, later typing stays', () => {
    const question = createQuestion('ORDERING');
    const sentState = after({ type: 'questionAdded', question });
    const from = sentState.draft;
    const sent = toInput(from);
    const saved = structuredClone({ ...stored, ...sent }) as QuizWithAnswers;
    (saved.questions[2] as { items: { itemId: string }[] }).items.forEach((item, i) => (item.itemId = `s${i}`));
    const state = [
      { type: 'basicsChanged', changes: { name: 'Dál' } },
      { type: 'savedAndStayed', from, sent, saved },
    ] as const;
    const next = state.reduce(quizDraftReducer, sentState);
    const items = (draft: QuizDraftState['draft']) =>
      (draft.questions[2] as { items: { id: string }[] }).items.map((item) => item.id);
    expect(items(next.initial)).toEqual(items(next.draft));
    expect(items(next.draft)[0]).toBe('s0');
    expect([next.initial.name, next.draft.name]).toEqual(['Kosti', 'Dál']);
  });

  it('that finds an older create: that quiz is what is stored, the form’s text stays', () => {
    const next = after(
      { type: 'basicsChanged', changes: { name: 'Novější' } },
      { type: 'olderCreateFound', quiz: { ...stored, name: 'Starší' } },
    );
    expect([next.initial.name, next.draft.name]).toEqual(['Starší', 'Novější']);
  });
});

describe('another model for a texture question', () => {
  const held = { ...createQuestion('TEXTURE_CLICK'), uid: 't1', modelId: 'm1', textureId: 'tx', areaId: 'a1' };
  const choose = (state: QuizDraftState, id: string) =>
    quizDraftReducer(state, { type: 'modelChosen', uid: 't1', model: { id, name: id } });
  const withArea = () => after({ type: 'questionAdded', question: held });

  it('the model it has changes nothing', () => {
    const state = withArea();
    expect(choose(state, 'm1')).toBe(state);
  });

  it('another one clears the area and says so', () => {
    const state = choose(withArea(), 'm2');
    expect(state.draft.questions[2]).toMatchObject({ modelId: 'm2', textureId: '', areaId: '' });
    expect(state.cleared).toEqual(['t1']);
  });
});
