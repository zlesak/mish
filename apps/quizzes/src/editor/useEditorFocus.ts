// Where the keyboard goes in the quiz editor (#553), and what is announced: after a change of the questions, to a
// finding, and to the notice or button that a save or a restart of the form leaves it to.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import type { QuestionType } from '@mish/quiz-core';
import type { DraftQuestion } from './draft';
import { useFailureFocus } from '@mish/ui/notification';
import { focusCandidates } from './check';
import { focusField } from './fields';
import { ADD_ANCHOR } from './QuestionsPanel';
import type { useQuizDraft } from './useQuizDraft';
import type { useQuizSave } from './useQuizSave';

/** The controls of a question's header that a move can start from, and so keep the keyboard. */
export type CardControl = 'title' | 'toggle' | 'menu';

type Focus = { kind: 'field'; candidates: readonly string[] } | { kind: 'move'; uid: string; control: CardControl };

/** The last move or removal, which "Vrátit zpět" takes back. `stored`: the form as it was saved then. */
export type Undo = { stored: object } & (
  { kind: 'moved'; uid: string; from: number } | { kind: 'removed'; question: DraftQuestion; index: number }
);

export interface EditorFocusInput {
  form: ReturnType<typeof useQuizDraft>;
  save: ReturnType<typeof useQuizSave>;
  /** The field a link into the editor asked for (the detail's "Spojit s kapitolou"). */
  arriveAt?: string | undefined;
  /** The form was started from the current version read again, or from a restored local draft. */
  reloaded: boolean;
  restored: boolean;
}

export function useEditorFocus({ form, save, arriveAt, reloaded, restored }: EditorFocusInput) {
  const { t } = useTranslation('quiz-editor');
  const { draft } = form;
  const [announcement, setAnnouncement] = useState('');
  const [focus, setFocus] = useState<Focus | null>(null);
  const [lastChange, setLastChange] = useState<Undo | null>(null);
  // A save that stays gives the questions the server's ids: what was before it is not put back.
  const undo = lastChange?.stored === form.initial ? lastChange : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const blockedRef = useRef<HTMLDivElement>(null);
  const publishFailedRef = useRef<HTMLDivElement>(null);
  const reloadedRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const reloadFailedRef = useRef<HTMLDivElement>(null);

  // Focus after the render that made the target exist (an opened card, a new row, a moved button).
  useEffect(() => {
    if (!focus || !rootRef.current) return;
    setFocus(null);
    if (focus.kind === 'field') {
      focusField(rootRef.current, focus.candidates);
      return;
    }
    const card = rootRef.current.querySelector(`[data-question="${focus.uid}"]`);
    const selector = { title: 'h3', toggle: '[data-control="toggle"]', menu: '[data-control="menu"] button' };
    card?.querySelector<HTMLElement>(selector[focus.control])?.focus();
  }, [focus]);

  // #385: after a refused publish the button that had the focus was disabled: the notice saying what is left takes it
  // instead of <body>.
  const publishFailed = save.state.status.is === 'publishFailed';
  useEffect(() => {
    if (publishFailed) publishFailedRef.current?.focus();
  }, [publishFailed]);

  // Only as the page opens, not for a form started again. In a task of its own, so it comes after the focus that the
  // shell gives a new page.
  useEffect(() => {
    if (!arriveAt || reloaded || restored) return undefined;
    const timer = setTimeout(() => setFocus({ kind: 'field', candidates: [arriveAt] }));
    return () => clearTimeout(timer);
    // eslint-disable-next-line @eslint-react/exhaustive-deps, react-hooks/exhaustive-deps
  }, []);

  // #432: "Načíst aktuální verzi" restarts the editor; the notice that the current version is loaded takes the focus
  // the dialog's button had.
  useEffect(() => {
    if (reloaded) reloadedRef.current?.focus();
  }, [reloaded]);

  // #438: "Obnovit" restarts the form from the local draft (QuizEditor keys it by the restore), so its button is gone
  // too; the notice that the unsaved edits are back takes the focus. Declared after the effects above, so it is the
  // last to focus when a restored form would also show the notice of a failed publish.
  useEffect(() => {
    if (restored) restoredRef.current?.focus();
  }, [restored]);

  // #438: a failed read of the current version leaves the form as it is; its notice takes the focus (again after each
  // failed "Zkusit znovu", whose button keeps the focus while pending).
  const reloadFailed = save.state.reload.failure;
  useEffect(() => {
    if (reloadFailed) reloadFailedRef.current?.focus();
  }, [reloadFailed]);

  // #438: the conflict dialog opens after the save, while its button was disabled (a browser moves the focus of a
  // disabled button to <body>), so the dialog has nothing to give the focus back to: the button is focused here.
  const { returnTo } = save.state;
  useEffect(() => {
    if (returnTo) rootRef.current?.querySelector<HTMLElement>(`[data-save-button="${returnTo.button}"]`)?.focus();
  }, [returnTo]);

  // #638: after a save that failed, back to the pressed button.
  useFailureFocus(
    save.error,
    () => rootRef.current?.querySelector<HTMLElement>(`[data-save-button="${save.pressedButton()}"]`),
    save.guard.pending !== null,
  );

  // The alert exists only after the render that follows a refusal, so the focus waits for that commit, not for a frame.
  const { refusals } = save.state;
  useEffect(() => {
    if (refusals > 0) blockedRef.current?.focus();
  }, [refusals]);

  function addQuestion(type: QuestionType) {
    setLastChange(null);
    form.addQuestion(type);
    const n = draft.questions.length + 1;
    setAnnouncement(t('announce.added', { n }));
    setFocus({ kind: 'field', candidates: [`/questions/${n - 1}`] });
  }
  function removeQuestion(index: number) {
    const left = draft.questions.length - 1;
    setLastChange({ kind: 'removed', question: draft.questions[index]!, index, stored: form.initial });
    form.removeQuestion(index);
    setAnnouncement(t('announce.removed', { n: index + 1 }));
    setFocus({
      kind: 'field',
      candidates: left > 0 ? [`/questions/${Math.min(index, left - 1)}`, ADD_ANCHOR] : [ADD_ANCHOR],
    });
  }
  function duplicateQuestion(index: number) {
    setLastChange(null);
    form.duplicateQuestion(index);
    setAnnouncement(t('announce.duplicated', { n: index + 2 }));
    setFocus({ kind: 'field', candidates: [`/questions/${index + 1}`] });
  }
  function moveTo(from: number, to: number) {
    form.moveQuestion(from, to);
    setAnnouncement(t('announce.moved', { n: to + 1, total: draft.questions.length }));
  }
  /** `control`: what keeps the keyboard, in the moved question. */
  function moveQuestion(from: number, to: number, control: CardControl) {
    if (to === from || to < 0 || to >= draft.questions.length) return;
    const { uid } = draft.questions[from]!;
    setLastChange({ kind: 'moved', uid, from, stored: form.initial });
    moveTo(from, to);
    setFocus({ kind: 'move', uid, control });
  }
  function undoChange() {
    if (!undo) return;
    setLastChange(null);
    if (undo.kind === 'moved') {
      const at = draft.questions.findIndex((q) => q.uid === undo.uid);
      if (at < 0) return;
      moveTo(at, undo.from);
      setFocus({ kind: 'move', uid: undo.uid, control: 'title' });
    } else {
      form.restoreQuestion(undo.index, undo.question);
      setAnnouncement(t('announce.restored', { n: undo.index + 1 }));
      setFocus({ kind: 'field', candidates: [`/questions/${undo.index}`] });
    }
  }

  /** Takes the keyboard to the field of a finding, opening its question first. */
  function showFinding(pointer: string) {
    form.openCards([pointer]);
    setFocus({ kind: 'field', candidates: [...focusCandidates(pointer), ADD_ANCHOR] });
  }

  return {
    rootRef,
    blockedRef,
    publishFailedRef,
    reloadedRef,
    restoredRef,
    reloadFailedRef,
    announcement,
    announce: setAnnouncement,
    addQuestion,
    removeQuestion,
    duplicateQuestion,
    moveQuestion,
    undo,
    undoChange,
    showFinding,
    /** #443: the keyboard goes to the form's first field, not to <body>. */
    toName: () => setFocus({ kind: 'field', candidates: ['/name'] }),
  };
}
