// The state of the editor's form (#553): the draft, and what of the view follows its questions (open cards, open 3D
// scenes, names of picked models). Pure; the ids of a new or copied question are made by the caller (useQuizDraft).
import type { QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';
import type { EditorFinding } from './check';
import { emptyDraft, fromQuiz, move, without, withStoredIds, type Draft, type DraftQuestion } from './draft';

/** Most 3D scenes alive at once: each is a WebGL context, and a browser gives a page only a handful. */
const MAX_SCENES = 2;

export interface QuizDraftState {
  /** What is stored, or the empty form of a new quiz. */
  initial: Draft;
  draft: Draft;
  expanded: ReadonlySet<string>;
  scenes: readonly string[];
  pickedNames: Readonly<Record<string, string>>;
  /** The server's findings about what was sent; the next change of the draft takes them back. */
  refused: readonly EditorFinding[];
  /** The questions whose correct area another model took away: said until one is chosen again. */
  cleared: readonly string[];
}

export type QuizDraftAction =
  | { type: 'basicsChanged'; changes: Partial<Omit<Draft, 'questions'>> }
  | { type: 'questionChanged'; uid: string; question: DraftQuestion }
  | { type: 'questionAdded'; question: DraftQuestion }
  | { type: 'questionRemoved'; index: number }
  /** A removed question put back where it was. */
  | { type: 'questionRestored'; index: number; question: DraftQuestion }
  /** `copy` goes right after the question at `index`. */
  | { type: 'questionDuplicated'; index: number; copy: DraftQuestion }
  | { type: 'questionMoved'; from: number; to: number }
  | { type: 'modelChosen'; uid: string; model: { id: string; name: string } }
  | { type: 'cardToggled'; uid: string }
  | { type: 'cardsOpened'; uids: readonly string[] }
  | { type: 'sceneToggled'; uid: string }
  | { type: 'saveAsked' }
  | { type: 'serverRefused'; findings: readonly EditorFinding[] }
  /** A save is stored and the editor stays: `from` is the draft as it was sent, in `sent`. */
  | { type: 'savedAndStayed'; from: Draft; sent: QuizInput; saved: QuizWithAnswers }
  /** An earlier create without an answer had made the quiz, with older text than the form's (#646). */
  | { type: 'olderCreateFound'; quiz: QuizWithAnswers };

/** `restored`: the local draft the form starts again from ("Obnovit"). */
export function startDraft({ quiz, restored }: { quiz?: QuizWithAnswers | undefined; restored?: Draft | undefined }) {
  const initial = quiz ? fromQuiz(quiz) : emptyDraft();
  const draft = restored ?? initial;
  // A stored quiz opens with its cards closed; a new or restored one with every card open.
  const open = !quiz || restored ? draft.questions.map((q) => q.uid) : [];
  const state: QuizDraftState = {
    initial,
    draft,
    expanded: new Set(open),
    scenes: [],
    pickedNames: {},
    refused: [],
    cleared: [],
  };
  return state;
}

const openedToo = (expanded: ReadonlySet<string>, uids: readonly string[]) => new Set([...expanded, ...uids]);
const latestScenes = (scenes: readonly string[], uid: string) => [...scenes, uid].slice(-MAX_SCENES);

/** The draft after a change of it, which takes the server's findings back. */
const changed = (state: QuizDraftState, changes: Partial<Draft>): QuizDraftState => ({
  ...state,
  draft: { ...state.draft, ...changes },
  refused: [],
});

export function quizDraftReducer(state: QuizDraftState, action: QuizDraftAction): QuizDraftState {
  const { questions } = state.draft;
  switch (action.type) {
    case 'basicsChanged':
      return changed(state, action.changes);
    case 'questionChanged':
      return changed(state, { questions: questions.map((q) => (q.uid === action.uid ? action.question : q)) });
    case 'questionAdded':
      return {
        ...changed(state, { questions: [...questions, action.question] }),
        expanded: openedToo(state.expanded, [action.question.uid]),
      };
    case 'questionRemoved':
      return changed(state, { questions: without(questions, action.index) });
    case 'questionRestored':
      return changed(state, {
        questions: [...questions.slice(0, action.index), action.question, ...questions.slice(action.index)],
      });
    case 'questionDuplicated': {
      const after = action.index + 1;
      return {
        ...changed(state, { questions: [...questions.slice(0, after), action.copy, ...questions.slice(after)] }),
        expanded: openedToo(state.expanded, [action.copy.uid]),
      };
    }
    case 'questionMoved':
      return changed(state, { questions: move(questions, action.from, action.to) });
    case 'modelChosen': {
      const { uid, model } = action;
      const held = questions.find((q) => q.uid === uid);
      // The model it already has: nothing changes, the correct area stays.
      if (held?.type !== 'TEXTURE_CLICK' || held.modelId === model.id) return state;
      const next = changed(state, {
        questions: questions.map((q) =>
          q.uid === uid && q.type === 'TEXTURE_CLICK' ? { ...q, modelId: model.id, textureId: '', areaId: '' } : q,
        ),
      });
      return {
        ...next,
        pickedNames: { ...state.pickedNames, [model.id]: model.name },
        scenes: state.scenes.includes(uid) ? state.scenes : latestScenes(state.scenes, uid),
        cleared: held.areaId && !state.cleared.includes(uid) ? [...state.cleared, uid] : state.cleared,
      };
    }
    case 'cardToggled': {
      const expanded = new Set(state.expanded);
      if (!expanded.delete(action.uid)) expanded.add(action.uid);
      return { ...state, expanded };
    }
    case 'cardsOpened':
      return action.uids.length === 0 ? state : { ...state, expanded: openedToo(state.expanded, action.uids) };
    case 'sceneToggled': {
      const { uid } = action;
      const scenes = state.scenes.includes(uid)
        ? state.scenes.filter((id) => id !== uid)
        : latestScenes(state.scenes, uid);
      return { ...state, scenes };
    }
    case 'saveAsked':
      return state.refused.length === 0 ? state : { ...state, refused: [] };
    case 'serverRefused':
      return { ...state, refused: action.findings };
    case 'savedAndStayed':
      // The server's ids (QZ-037), into what is stored and into what was typed since alike.
      return {
        ...state,
        initial: withStoredIds(action.from, action.sent, action.saved),
        draft: withStoredIds(state.draft, action.sent, action.saved),
      };
    case 'olderCreateFound':
      return { ...state, initial: fromQuiz(action.quiz) };
  }
}
