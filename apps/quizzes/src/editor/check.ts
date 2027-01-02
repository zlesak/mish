// The Kontrola of the editor (#90, #58): `validateQuiz` and `checkQuizRefs` of @mish/quiz-core run over the form's
// data on every change, so the teacher sees what the server will say (422 VALIDATION_FAILED, MODEL_NOT_PUBLISHED,
// AREA_NOT_FOUND) before pressing save. The rules live there; this file only prepares the input (the tidy of
// `normalizeQuiz`, the models the questions refer to) and sorts the findings by what they block. The server stays the
// authority: its findings arrive by the same `pointer` and are shown at the same places (`serverFindings`).
import {
  checkQuizRefs,
  hintHasAnswer,
  normalizeQuiz,
  validateQuiz,
  type Finding,
  type ModelCheckRef,
  type Quiz as CoreQuiz,
  type QuizInput as CoreQuizInput,
} from '@mish/quiz-core';
import type { QuizInput } from '@mish/api-client/quizzes';
import { toInput, type Draft } from './draft';

/** `save`: the form cannot be stored. `publish`: it can be stored as a draft, but not published (or saved, when published). */
export type Blocks = 'save' | 'publish';

export interface EditorFinding extends Finding {
  blocks: Blocks;
  /** Told by the server (a 422), not by this check. */
  server?: boolean;
}

/** What is known about a model a texture question refers to. */
export type ModelStatus = { status: 'loading' | 'unknown' | 'missing' } | { status: 'ready'; ref: ModelCheckRef };

export interface CheckInput {
  draft: Draft;
  models: ReadonlyMap<string, ModelStatus>;
  /** False when the chapter list has been read completely and does not contain the quiz's chapter. */
  chapterExists: boolean;
}

export interface QuizCheck {
  findings: EditorFinding[];
  /** The models of the texture questions are all known (no "checking models" yet). */
  modelsReady: boolean;
  /** Some model could not be read (not merely loading): the server will judge it. */
  modelsUnknown: boolean;
  /** The body to send, built from the form (the server tidies and re-ids it itself). */
  body: QuizInput;
}

let counter = 0;
/** Ids for the local check only: `normalizeQuiz` wants a generator for the ids it re-mints; none of them is sent. */
const checkId = () => `c${++counter}`;

export function checkDraft({ draft, models, chapterExists }: CheckInput): QuizCheck {
  const body = toInput(draft);
  const normalized = normalizeQuiz(body as unknown as CoreQuizInput, { makeId: checkId });
  // QZ-070: what stops storing a draft, and what stops only publishing (the rest: what is not finished).
  const invalid = validateQuiz(normalized, { draft: true });
  const key = (f: Finding) => `${f.pointer} ${f.code}`;
  const invalidKeys = new Set(invalid.map(key));
  const unfinished = validateQuiz(normalized).filter((f) => !invalidKeys.has(key(f)));
  const modelsUnknown = [...models.values()].some((m) => m.status === 'unknown');
  const modelIds = new Set(
    draft.questions.flatMap((q) => (q.type === 'TEXTURE_CLICK' && q.modelId !== '' ? [q.modelId] : [])),
  );
  // Still loading, or unreadable for a reason that says nothing about the model: not judged (the server judges on save).
  const modelsReady = [...modelIds].every((id) => {
    const status = models.get(id)?.status;
    return status === 'ready' || status === 'missing';
  });
  const own = [
    ...invalid.map((f) => ({ ...f, blocks: 'save' as const })),
    ...unfinished.map((f) => ({ ...f, blocks: 'publish' as const })),
  ];
  // A body the draft rules refuse has no references to judge. Models still loading are not judged yet (no false
  // "not found").
  if (invalid.length > 0 || !modelsReady) return { findings: own, modelsReady, modelsUnknown, body };
  const quiz = normalized as CoreQuiz;
  const known = new Map<string, ModelCheckRef>();
  for (const id of modelIds) {
    const model = models.get(id);
    if (model?.status === 'ready') known.set(id, model.ref);
  }
  const refs = { models: known, chapterExists };
  const save = checkQuizRefs(quiz, refs, 'save');
  const saveKeys = new Set(save.map(key));
  const chapter: Finding[] =
    quiz.chapterId !== null && !chapterExists ? [{ pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' }] : [];
  const publishOnly = [...chapter, ...checkQuizRefs(quiz, refs, 'publish').filter((f) => !saveKeys.has(key(f)))];
  return {
    findings: [
      ...own,
      ...save.map((f) => ({ ...f, blocks: 'save' as const })),
      ...publishOnly.map((f) => ({ ...f, blocks: 'publish' as const })),
    ],
    modelsReady,
    modelsUnknown,
    body,
  };
}

/**
 * Which findings stop the action. A published quiz is checked like a publication on every save (updateQuiz), so for it
 * `publish` findings block saving too.
 */
export function blocking(findings: readonly EditorFinding[], intent: 'save' | 'publish', published: boolean) {
  const publishing = intent === 'publish' || published;
  return findings.filter((f) => f.blocks === 'save' || publishing);
}

/** The server's findings of a 422 (`errors[]` of the problem), as findings shown at the same places. */
export function serverFindings(
  errors: readonly { pointer?: string; code: string; params?: Record<string, unknown> }[],
  fallbackCode: string,
  /** `publish`: the quiz is stored and only its publication was refused. */
  blocks: Blocks = 'save',
): EditorFinding[] {
  return errors
    .filter((e) => typeof e.pointer === 'string')
    .map((e) => {
      const params: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(e.params ?? {}))
        if (typeof v === 'string' || typeof v === 'number') params[k] = v;
      const q = /^\/questions\/(\d+)/.exec(e.pointer!)?.[1];
      if (q !== undefined && params['question'] === undefined) params['question'] = Number(q) + 1;
      return { pointer: e.pointer!, code: e.code || fallbackCode, params, blocks, server: true };
    });
}

/** Questions (0-based) whose hint, which the student reads, holds an accepted answer. A note: it blocks nothing. */
export const hintsWithAnswer = (draft: Draft): number[] =>
  draft.questions.flatMap((q, i) => {
    if (q.type !== 'OPEN_TEXT') return [];
    const answers = q.answers.map((a) => a.text);
    return hintHasAnswer(q.placeholder, answers, q.requireDiacritics === true) ? [i] : [];
  });

/** The question a pointer is in (0-based), or null for the quiz itself. */
export function questionOf(pointer: string): number | null {
  const q = /^\/questions\/(\d+)(?:\/|$)/.exec(pointer)?.[1];
  return q === undefined ? null : Number(q);
}

/**
 * The pointers to try for focusing, most specific first: the pointer itself, then each shorter path, ending at the
 * question's card (`/questions/3`) – a finding about a list or a key points at a place with no field of its own.
 */
export function focusCandidates(pointer: string): string[] {
  const parts = pointer.split('/').slice(1);
  const out: string[] = [];
  for (let n = parts.length; n >= 1; n--) out.push(`/${parts.slice(0, n).join('/')}`);
  return out;
}
