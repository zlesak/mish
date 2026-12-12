import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { LearningObjectType, LearningStatement } from '@mish/service-kit';
import type { XapiStatement } from './xapi-schema';

/**
 * The research export's mapping of a stored statement (`analytics_statements`, the compact xAPI subset of ADR 0008 R71)
 * to xAPI 1.0.3 statements (R80, AN-061, AN-062):
 *
 * - **actor** = `{ account: { homePage: origin, name } }` where `name` = the first 16 bytes of
 *   HMAC-SHA-256(`k`, export key) in base64url: the stored pseudonym re-keyed with a key of this one export. The key is
 *   32 random bytes made when a mapper is created (one per export job run) and held only in its closure: never stored,
 *   never logged, never in the job's payload. So export pseudonyms differ from the database's `k` and two exports
 *   cannot be joined with each other (AN-061).
 * - **ids** are UUID v5 in a namespace derived from the same key (HMAC(export key, 'statements')): deterministic inside
 *   one export (an `answered` refers to its `completed`), different across exports, so an id is never a join key
 *   (AN-062, DEVCR-AN-1 M1).
 * - a quiz `completed` becomes one `completed` plus one `answered` per question the learner answered (name
 *   `<statementId>/<questionId>`); a skipped question has no `answered` (nothing was answered), the completion still
 *   counts it in its score. Question ids are unique only inside their quiz, so the question IRI carries the quiz.
 * - no name, e-mail or anything else of the person: the stored record has none (AN-001, AN-002) and the strict schema
 *   (xapi-schema.ts) refuses any other actor field.
 * - **coarse time, no attempt, no key** (the user's decision on DEVCR-AN-9 MAJOR-1/2): `timestamp` is the UTC hour of
 *   `ts` (floored), durations are rounded to {@link DURATION_STEP_MS} (whole seconds), the attempt number `c.attempt`
 *   and the time of each question's last answer (`lastMs`) are not exported at all, and the quiz's answer key never
 *   leaves the system (correctness is `result.success`). The ids come from `statementId` – a random UUID v4, no time in
 *   it – hashed in the export key's namespace.
 * - **This does not make the export unlinkable** (DEVCR-AN-9 R2-MAJOR-1): whoever can read `assessment_attempts` or
 *   `assessment_results` (the operator, a backup) sees quiz, start/submit time and score of every attempt; the hour,
 *   the score and the duration in seconds of a `completed` match one attempt almost uniquely in a group of any size,
 *   and one matched row reveals the export pseudonym and so every row of that learner in the file. The export is
 *   pseudonymous personal data (docs/analytics.md, Pseudonymizace).
 */

const VERB_BASE = 'http://adlnet.gov/expapi/verbs/';
const ACTIVITY_TYPE_BASE = 'http://adlnet.gov/expapi/activities/';
const NAME_BYTES = 16;

/** ADL activity types of our objects. */
const ACTIVITY_TYPE: Record<LearningObjectType | 'question', string> = {
  chapter: `${ACTIVITY_TYPE_BASE}module`,
  subchapter: `${ACTIVITY_TYPE_BASE}lesson`,
  quiz: `${ACTIVITY_TYPE_BASE}assessment`,
  model: `${ACTIVITY_TYPE_BASE}media`,
  'model-area': `${ACTIVITY_TYPE_BASE}interaction`,
  question: `${ACTIVITY_TYPE_BASE}cmi.interaction`,
};

/** RFC 4122 §4.3: SHA-1 of namespace + name, version 5, variant 10. */
export function uuidV5(namespace: Buffer, name: string): string {
  if (namespace.length !== 16) throw new Error('a UUID namespace has 16 bytes');
  const hash = createHash('sha1').update(namespace).update(name, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The step durations are rounded to (R80): whole seconds for now. One constant, so whole minutes (60_000) is a
 * one-line change if the user or the DPO asks for coarser data (DEVCR-AN-9 round 2).
 */
export const DURATION_STEP_MS = 1000;

/** ISO 8601 duration rounded to {@link DURATION_STEP_MS}, written in whole seconds. */
export function isoDuration(ms: number): string {
  return `PT${(Math.round(ms / DURATION_STEP_MS) * DURATION_STEP_MS) / 1000}S`;
}

const HOUR_MS = 3600_000;
/** The UTC hour a time falls in (R80): the export never carries minutes, seconds or milliseconds. */
export const hourOf = (date: Date): string => new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS).toISOString();

/** An answer token as an xAPI response part: a matching pair `a=b` is written `a[.]b`; items are joined with `[,]`. */
const response = (tokens: readonly string[]): string => tokens.map((t) => t.replace('=', '[.]')).join('[,]');

export interface XapiMapper {
  /** The xAPI statements of one stored statement (one, or 1 + N answered questions for a completed quiz). */
  map(statement: LearningStatement): XapiStatement[];
}

/**
 * A mapper for one export. `exportKey` is for tests only (determinism inside one key); the job never passes it, so
 * every run gets a fresh random key that dies with the mapper.
 */
export function createXapiMapper(origin: string, exportKey: Buffer = randomBytes(32)): XapiMapper {
  const base = origin.replace(/\/+$/, '');
  const namespace = createHmac('sha256', exportKey).update('statements').digest().subarray(0, 16);
  const pseudonym = (k: string): string =>
    createHmac('sha256', exportKey).update(k).digest().subarray(0, NAME_BYTES).toString('base64url');
  const ext = (name: string) => `${base}/xapi/extensions/${name}`;
  const activity = (type: LearningObjectType | 'question', id: string, parent?: string) => ({
    objectType: 'Activity' as const,
    // Subchapter, area and question ids are unique only inside their chapter, model or quiz: the parent is in the IRI.
    id: `${base}/xapi/activities/${type}/${parent === undefined ? '' : `${encodeURIComponent(parent)}/`}${encodeURIComponent(id)}`,
    definition: { type: ACTIVITY_TYPE[type] },
  });
  const verb = (v: string) => ({ id: `${VERB_BASE}${v}`, display: { 'en-US': v } });

  return {
    map(s: LearningStatement): XapiStatement[] {
      const actor = { objectType: 'Agent' as const, account: { homePage: base, name: pseudonym(s.k) } };
      const id = uuidV5(namespace, s._id);
      const timestamp = hourOf(s.ts);

      const contextExtensions: Record<string, string | number> = {
        [ext('source')]: s.c.src,
        [ext('release')]: s.c.rel,
      };
      if (s.c.modelVersion !== undefined) contextExtensions[ext('model-version')] = s.c.modelVersion;

      const parent = s.o.p === undefined ? undefined : [activity(s.o.t === 'model-area' ? 'model' : 'chapter', s.o.p)];
      // A quiz (and its questions) of a chapter: the chapter groups them.
      const grouping =
        s.o.t === 'quiz' && s.c.chapterId !== undefined ? [activity('chapter', s.c.chapterId)] : undefined;

      const result: NonNullable<XapiStatement['result']> = {};
      const r = s.r;
      if (r?.score !== undefined) result.score = { scaled: r.score };
      if (s.v === 'completed') result.completion = true;
      if (r?.durationMs !== undefined) result.duration = isoDuration(r.durationMs);
      const resultExtensions: Record<string, string | number | number[]> = {};
      if (r?.completion !== undefined) resultExtensions[ext('completion')] = r.completion;
      if (r?.rot !== undefined) resultExtensions[ext('rotations')] = r.rot;
      if (r?.zoom !== undefined) resultExtensions[ext('zooms')] = r.zoom;
      if (r?.tex !== undefined) resultExtensions[ext('texture-switches')] = r.tex;
      if (r?.uv !== undefined) resultExtensions[ext('uv')] = [...r.uv];
      if (Object.keys(resultExtensions).length > 0) result.extensions = resultExtensions;

      const main: XapiStatement = {
        id,
        actor,
        verb: verb(s.v),
        object: activity(s.o.t, s.o.id, s.o.p),
        ...(Object.keys(result).length > 0 ? { result } : {}),
        context: {
          platform: 'MISH',
          ...(parent !== undefined || grouping !== undefined
            ? {
                contextActivities: {
                  ...(parent === undefined ? {} : { parent }),
                  ...(grouping === undefined ? {} : { grouping }),
                },
              }
            : {}),
          extensions: contextExtensions,
        },
        timestamp,
        version: '1.0.3',
      };
      if (!(s.v === 'completed' && s.o.t === 'quiz')) return [main];

      // AN-062: the completion split per question, each referring to its completed statement.
      const quiz = activity('quiz', s.o.id);
      const answered = (r?.q ?? [])
        .filter((q) => q.o !== 'unanswered')
        .map((q): XapiStatement => {
          const qResult: NonNullable<XapiStatement['result']> = {};
          qResult.success = q.o === 'correct';
          if (q.resp !== undefined) qResult.response = response(q.resp);
          const qExtensions: Record<string, string | number | boolean> = { [ext('outcome')]: q.o };
          if (q.off === true) qExtensions[ext('offline')] = true;
          qResult.extensions = qExtensions;
          const question = activity('question', q.id, s.o.id);
          return {
            id: uuidV5(namespace, `${s._id}/${q.id}`),
            actor,
            verb: verb('answered'),
            // No answer key (DEVCR-AN-9 MAJOR-2): `q.key` is never read here.
            object: question,
            result: qResult,
            context: {
              platform: 'MISH',
              statement: { objectType: 'StatementRef', id },
              contextActivities: { parent: [quiz], ...(grouping === undefined ? {} : { grouping }) },
              extensions: contextExtensions,
            },
            timestamp,
            version: '1.0.3',
          };
        });
      return [main, ...answered];
    },
  };
}
