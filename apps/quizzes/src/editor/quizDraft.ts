// The state of the editor's form (#553): the draft, and what of the view follows its questions (the chosen one, the way
// back from a move or a deletion, open 3D scenes, names of picked models). Pure; the ids of a new or copied question are made by the caller (useQuizDraft).
import type { QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';
import type { EditorFinding } from './check';
import { emptyDraft, fromQuiz, move, without, withStoredIds, type Draft, type DraftQuestion } from './draft';

/** Most 3D scenes alive at once: each is a WebGL context, and a browser gives a page only a handful. */
const MAX_SCENES = 2;

/** The last move or deletion, which "Vrátit zpět" takes back until a save, an addition, a copy or a newer one. */
export type Undo =
  { kind: 'moved'; uid: string; from: number } | { kind: 'removed'; question: DraftQuestion; index: number };

export interface QuizDraftState {
  /** What is stored, or the empty form of a new quiz. */
  initial: Draft;
  draft: Draft;
  /** The question chosen in the outline; null: the name and the settings. */
  current: string | null;
  undo: Undo | null;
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
  /** The last move or deletion taken back. */
  | { type: 'undone' }
  /** `copy` goes right after the question at `index`. */
  | { type: 'questionDuplicated'; index: number; copy: DraftQuestion }
  | { type: 'questionMoved'; from: number; to: number }
  | { type: 'modelChosen'; uid: string; model: { id: string; name: string } }
  | { type: 'shown'; uid: string | null }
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
  // A copy kept before a setting was a field has none: the stored one stands.
  const { passPercent, due, dueDay, dueTime, closeAfterDue } = initial;
  const draft = !restored
    ? initial
    : restored.passPercent === undefined || restored.due === undefined
      ? Object.assign({ passPercent, due, dueDay, dueTime, closeAfterDue }, restored)
      : restored;
  const state: QuizDraftState = {
    initial,
    draft,
    current: null,
    undo: null,
    scenes: [],
    pickedNames: {},
    refused: [],
    cleared: [],
  };
  return state;
}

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
      // The way back goes with a save, an addition, a copy and a newer move or deletion; typing keeps it (QZ-052).
      return {
        ...changed(state, { questions: [...questions, action.question] }),
        current: action.question.uid,
        undo: null,
      };
    case 'questionRemoved': {
      const left = without(questions, action.index);
      const question = questions[action.index]!;
      return {
        ...changed(state, { questions: left }),
        // The neighbour of the deleted one is chosen in its place.
        current:
          state.current === question.uid ? (left[Math.min(action.index, left.length - 1)]?.uid ?? null) : state.current,
        undo: { kind: 'removed', question, index: action.index },
      };
    }
    case 'questionDuplicated': {
      const after = action.index + 1;
      return {
        ...changed(state, { questions: [...questions.slice(0, after), action.copy, ...questions.slice(after)] }),
        current: action.copy.uid,
        undo: null,
      };
    }
    case 'questionMoved': {
      const { from, to } = action;
      return {
        ...changed(state, { questions: move(questions, from, to) }),
        undo: { kind: 'moved', uid: questions[from]!.uid, from },
      };
    }
    case 'undone': {
      const { undo } = state;
      if (!undo) return state;
      if (undo.kind === 'moved') {
        const at = questions.findIndex((q) => q.uid === undo.uid);
        return { ...changed(state, { questions: move(questions, at, undo.from) }), undo: null };
      }
      const back = [...questions.slice(0, undo.index), undo.question, ...questions.slice(undo.index)];
      return { ...changed(state, { questions: back }), current: undo.question.uid, undo: null };
    }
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
    case 'shown':
      return state.current === action.uid ? state : { ...state, current: action.uid };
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
        // What was before the save is not put back: it holds the ids of before.
        undo: null,
      };
    case 'olderCreateFound':
      return { ...state, initial: fromQuiz(action.quiz), undo: null };
  }
}
