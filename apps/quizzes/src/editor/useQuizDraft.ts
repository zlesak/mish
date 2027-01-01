import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';
import type { QuestionType } from '@mish/quiz-core';
import type { EditorFinding } from './check';
import { createQuestion, duplicate, type Draft, type DraftQuestion } from './draft';
import { quizDraftReducer, startDraft } from './quizDraft';

export interface QuizDraftInput {
  /** The stored quiz; absent while a new one is written. */
  quiz: QuizWithAnswers | undefined;
  /** The local draft the form starts again from ("Obnovit"). */
  restored: Draft | undefined;
}

/** The draft of the form (quizDraft.ts): its state and what the author does to it. */
export function useQuizDraft({ quiz, restored }: QuizDraftInput) {
  const [state, dispatch] = useReducer(quizDraftReducer, { quiz, restored }, startDraft);
  const { initial, draft } = state;
  const initialJson = useMemo(() => JSON.stringify(initial), [initial]);
  // The latest draft, for a save that goes on after waiting.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  });

  return {
    ...state,
    draftRef,
    changed: JSON.stringify(draft) !== initialJson,
    changeBasics: (changes: Partial<Omit<Draft, 'questions'>>) => dispatch({ type: 'basicsChanged', changes }),
    changeQuestion: (uid: string, question: DraftQuestion) => dispatch({ type: 'questionChanged', uid, question }),
    addQuestion: (type: QuestionType) => dispatch({ type: 'questionAdded', question: createQuestion(type) }),
    removeQuestion: (index: number) => dispatch({ type: 'questionRemoved', index }),
    undoChange: () => dispatch({ type: 'undone' }),
    duplicateQuestion(index: number) {
      dispatch({ type: 'questionDuplicated', index, copy: duplicate(draft.questions[index]!) });
    },
    moveQuestion: (from: number, to: number) => dispatch({ type: 'questionMoved', from, to }),
    chooseModel: (uid: string, model: { id: string; name: string }) => dispatch({ type: 'modelChosen', uid, model }),
    show: (uid: string | null) => dispatch({ type: 'shown', uid }),
    toggleScene: (uid: string) => dispatch({ type: 'sceneToggled', uid }),
    forgetRefused: () => dispatch({ type: 'saveAsked' }),
    showRefused: (findings: readonly EditorFinding[]) => dispatch({ type: 'serverRefused', findings }),
    stayedAfterSave: (from: Draft, sent: QuizInput, saved: QuizWithAnswers) =>
      dispatch({ type: 'savedAndStayed', from, sent, saved }),
    findOlderCreate: (found: QuizWithAnswers) => dispatch({ type: 'olderCreateFound', quiz: found }),
  };
}
