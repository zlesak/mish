import { z } from 'zod';
import {
  LEARNING_EVENT_TYPE,
  LEARNING_EVENT_VERSION,
  learningStatementSchema,
  type EventRegistry,
} from '@mish/service-kit';

// The registry of the domain events (docs/events.md, KD-03): every type the modules publish, with the version and the
// shape of its data. It types `publish` (the augmentation below), and the consumers read with it (`readEvent`). A field
// a schema does not name is ignored, so a new field keeps the version.

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** A token's `sub`: OIDC allows up to 255 characters. */
const sub = z.string().min(1).max(255);
const version = z.number().int().min(1);
const name = z.string();
const state = z.enum(['draft', 'published']);
const modelIds = z.array(id);
/**
 * Whatever `toISOString()` writes, years beyond 0000–9999 included: the API takes an offset, which can push an instant
 * over either end, and neither chapters nor courses bound the year.
 */
const isoInstant = z.string().refine((v) => {
  const date = new Date(v);
  return !Number.isNaN(date.getTime()) && date.toISOString() === v;
});
const instant = isoInstant.nullable();

const v1 = <T extends z.ZodType>(data: T) => ({ version: 1 as const, data });

const model = z.object({ modelId: id, name, version });
const chapter = z.object({ chapterId: id, name, state, version });
/** What the usage projection of `models` keeps: it shows the id of an entry without a name (MOD-010). */
const used = { name: name.nullable(), modelIds };
const quiz = z.object({ quizId: id, name, state, version });
const quizName = z.object({ quizId: id, name, version });
const course = z.object({ courseId: id, version });

export const EVENTS = {
  ModelChanged: v1(model.extend({ state, ownerId: sub.nullable() })),
  ModelPublished: v1(model),
  ModelUnpublished: v1(model),
  ModelDeleted: v1(model),
  ChapterCreated: v1(chapter),
  ChapterUpdated: v1(chapter.extend({ ownerId: sub.nullable() })),
  ChapterDeleted: v1(z.object({ chapterId: id, modelIds, version })),
  ChapterModelsChanged: v1(chapter.extend(used)),
  ChapterPublished: v1(z.object({ chapterId: id, name, version })),
  QuizChanged: v1(quiz.extend({ ownerId: sub.nullable(), chapterId: id.nullable() })),
  QuizPublished: v1(quizName),
  QuizUnpublished: v1(quizName),
  QuizDeleted: v1(quizName.extend({ ownerId: sub.nullable(), modelIds })),
  QuizModelsChanged: v1(quiz.extend(used)),
  GroupDeleted: v1(z.object({ groupId: id, version })),
  CourseAccessGranted: v1(
    course.extend({
      grantId: id,
      target: z.discriminatedUnion('type', [
        z.object({ type: z.literal('user'), userId: sub }),
        z.object({ type: z.literal('group'), groupId: id }),
        z.object({ type: z.literal('all-authenticated') }),
      ]),
      validFrom: instant,
      validTo: instant,
      chapterIds: z.array(id),
      ownerIds: z.array(sub),
      createdByAdmin: z.boolean(),
      creatorId: sub,
    }),
  ),
  CourseAccessRevoked: v1(course.extend({ grantId: id })),
  CourseChaptersChanged: v1(course.extend({ chapterIds: z.array(id), ownerIds: z.array(sub) })),
  CourseDeleted: v1(course),
  [LEARNING_EVENT_TYPE]: { version: LEARNING_EVENT_VERSION, data: learningStatementSchema },
} satisfies EventRegistry;

export type EventType = keyof typeof EVENTS;
export type EventData<K extends EventType> = z.input<(typeof EVENTS)[K]['data']>;

type Events = typeof EVENTS;
declare module '@mish/service-kit' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- module augmentation: the kit types publish by it
  interface EventCatalog extends Events {}
}
