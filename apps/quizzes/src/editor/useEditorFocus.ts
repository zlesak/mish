// Where the keyboard goes in the quiz editor (#553), and what is announced: after a change of the questions, to a
// finding, and to the notice or button that a save or a restart of the form leaves it to.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import type { QuestionType } from '@mish/quiz-core';
import { useFailureFocus } from '@mish/ui/notification';
import { focusCandidates, questionOf } from './check';
import { ADD_ANCHOR, BASICS, focusField } from './fields';
import type { useQuizDraft } from './useQuizDraft';
import type { useQuizSave } from './useQuizSave';

/** What of a question, on its card or on its row of the outline, keeps the keyboard. */
export type Control = 'title' | 'menu';
/** Where a change was asked for: the card of the question, or its row in the outline. */
export type Place = 'card' | 'row';

type Focus =
  | { kind: 'field'; candidates: readonly string[] }
  | { kind: 'move'; place: Place; uid: string; control: Control }
  /** "Vrátit zpět" where a question was deleted in the outline. */
  | { kind: 'gone' }
  /** Into the window, the keyboard stays. */
  | { kind: 'scroll'; field: string };

const MENU = '[data-control="menu"] button';
const ON_CARD = { title: 'h3', menu: MENU };
const ON_ROW = { title: '[data-outline-item]', menu: MENU };

export interface EditorFocusInput {
  form: ReturnType<typeof useQuizDraft>;
  save: ReturnType<typeof useQuizSave>;
  /** The field a link into the editor asked for (the detail's "Spojit s kapitolou"). */
  arriveAt?: string | undefined;
  /** The form was started from the current version read again, or from a restored local draft. */
  reloaded: boolean;
  restored: boolean;
  /** Every question is on the page, not only the chosen one. */
  whole: boolean;
  /** The outline stands in a panel: the way back of a deletion is beside the content, not in the outline. */
  narrow: boolean;
}

export function useEditorFocus({ form, save, arriveAt, reloaded, restored, whole, narrow }: EditorFocusInput) {
  const { t } = useTranslation('quiz-editor');
  const { draft } = form;
  const [announcement, setAnnouncement] = useState('');
  const [focus, setFocus] = useState<Focus | null>(null);
  const { undo } = form;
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
    // The outline of a narrow window stands in a panel, outside the editor's own element.
    if (focus.kind === 'gone') document.querySelector<HTMLElement>('[data-outline-gone] button')?.focus();
    else if (focus.kind === 'scroll') {
      const target = rootRef.current.querySelector(`[data-field="${focus.field}"]`);
      // One question at a time stands where the last one did: the page moves only when its top is out of sight.
      if (target && (whole || target.getBoundingClientRect().top < 0)) target.scrollIntoView?.({ block: 'start' });
    } else {
      const attribute = focus.place === 'row' ? 'data-outline-row' : 'data-question';
      const of = document.querySelector(`[${attribute}="${focus.uid}"]`);
      of?.querySelector<HTMLElement>((focus.place === 'row' ? ON_ROW : ON_CARD)[focus.control])?.focus();
    }
  }, [focus, whole]);

  // #385: after a refused publish the button that had the focus was disabled: the notice saying what is left takes it
  // instead of <body>.
  const publishFailed = save.state.status.is === 'publishFailed';
  useEffect(() => {
    if (publishFailed) publishFailedRef.current?.focus();
  }, [publishFailed]);

  // Once, and not after the author has focused or pressed something here: `arriveAt` may come late (a model is read).
  const arrivedRef = useRef(false);
  useEffect(() => {
    const root = rootRef.current;
    const acted = () => void (arrivedRef.current = true);
    const events = ['focusin', 'pointerdown', 'keydown'];
    events.forEach((type) => root?.addEventListener(type, acted));
    return () => events.forEach((type) => root?.removeEventListener(type, acted));
  }, []);

  // Only as the page opens, not for a form started again. In a task of its own, so it comes after the focus that the
  // shell gives a new page.
  useEffect(() => {
    if (!arriveAt || reloaded || restored || arrivedRef.current) return undefined;
    // As a finding of the Kontrola leads: its question is shown, one question at a time too.
    const timer = setTimeout(() => {
      if (arrivedRef.current) return;
      arrivedRef.current = true;
      showFinding(arriveAt);
    });
    return () => clearTimeout(timer);
    // eslint-disable-next-line @eslint-react/exhaustive-deps, react-hooks/exhaustive-deps
  }, [arriveAt]);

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
    form.addQuestion(type);
    const n = draft.questions.length + 1;
    setAnnouncement(t('announce.added', { n }));
    setFocus({ kind: 'field', candidates: [`/questions/${n - 1}`] });
  }
  function removeQuestion(index: number, place: Place) {
    const left = draft.questions.length - 1;
    form.removeQuestion(index);
    const said = t('announce.removed', { n: index + 1 });
    // From a card of a wide window the keyboard goes on in the content; the way back is in the outline only.
    setAnnouncement(place === 'card' && !narrow ? `${said} ${t('announce.wayBack')}` : said);
    // The row that was pressed is gone: its way back takes the keyboard. From the card it goes to the neighbour.
    setFocus(
      place === 'row'
        ? { kind: 'gone' }
        : {
            kind: 'field',
            candidates: left > 0 ? [`/questions/${Math.min(index, left - 1)}`, ADD_ANCHOR] : [ADD_ANCHOR],
          },
    );
  }
  function duplicateQuestion(index: number) {
    form.duplicateQuestion(index);
    setAnnouncement(t('announce.duplicated', { n: index + 2 }));
    setFocus({ kind: 'field', candidates: [`/questions/${index + 1}`] });
  }
  const sayPlace = (to: number) => setAnnouncement(t('announce.moved', { n: to + 1, total: draft.questions.length }));
  /** `control`: what keeps the keyboard, in the moved question. */
  function moveQuestion(from: number, to: number, place: Place, control: Control) {
    if (to === from || to < 0 || to >= draft.questions.length) return;
    form.moveQuestion(from, to);
    sayPlace(to);
    setFocus({ kind: 'move', place, uid: draft.questions[from]!.uid, control });
  }
  function undoChange(place: Place) {
    if (!undo) return;
    form.undoChange();
    if (undo.kind === 'moved') {
      sayPlace(undo.from);
      setFocus({ kind: 'move', place, uid: undo.uid, control: 'title' });
    } else {
      setAnnouncement(t('announce.restored', { n: undo.index + 1 }));
      setFocus(
        place === 'row'
          ? { kind: 'move', place, uid: undo.question.uid, control: 'title' }
          : { kind: 'field', candidates: [`/questions/${undo.index}`] },
      );
    }
  }

  /**
   * Chooses a question (null: the name and the settings). The keyboard goes to its heading, or, with `stay`, remains
   * where it is and only the heading comes into the window.
   */
  function open(uid: string | null, stay = false) {
    form.show(uid);
    const index = draft.questions.findIndex((q) => q.uid === uid);
    const field = uid === null ? BASICS : `/questions/${index}`;
    setFocus(stay ? { kind: 'scroll', field } : { kind: 'field', candidates: [field] });
  }

  /** Takes the keyboard to the field of a finding, showing its question or the settings first. */
  function showFinding(pointer: string) {
    const index = questionOf(pointer);
    if (index !== null) form.show(draft.questions[index]?.uid ?? null);
    else if (pointer !== '/questions') form.show(null);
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
    open,
    showFinding,
    /** #443: the keyboard goes to the form's first field, not to <body>. */
    toName() {
      form.show(null);
      setFocus({ kind: 'field', candidates: ['/name'] });
    },
  };
}
