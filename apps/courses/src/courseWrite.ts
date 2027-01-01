// One save of the course editor, after its checks: the storing (@mish/remote-kit/store-item), and what the editor makes
// of each end: notices, the fields, the cached copies and the address. No hooks here.
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { editorQueryKey, isApiError, type LostSave, type OpenCreate, savedBy, type SavedBy } from '@mish/api-client';
import {
  createCourse,
  getCourse,
  getGetCourseQueryKey,
  updateCourse,
  type Course,
  type CourseInput,
} from '@mish/api-client/courses';
import type { TFunction } from '@mish/i18n';
import { warnLeftStore } from '@mish/remote-kit/save';
import { storeItem, type StoreOutcome } from '@mish/remote-kit/store-item';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { dropCourseCopies, reloadCourse, reloadCourseLists } from './common/copies';
import type { EditorChapter } from './order';
import { hrefs } from './routes';

/**
 * Names the course gives (#431): its owners' (`owners`, CRS-033, only for those who manage them) over the creator's.
 * An owner without a name (never signed in, erased) is left out, so the editor shows the neutral label for her.
 */
export const courseNames = (course: Course | null): ReadonlyMap<string, string> => {
  const known = new Map<string, string>();
  if (course?.creatorId && course.creatorName) known.set(course.creatorId, course.creatorName);
  for (const owner of course?.owners ?? []) if (owner.name) known.set(owner.id, owner.name);
  return known;
};

export const toItems = (course: Course | null): EditorChapter[] =>
  (course?.chapters ?? []).map((c) => ({
    chapterId: c.chapterId,
    name: c.name,
    state: c.state,
    ...(c.grantingOwnerIds === undefined ? {} : { grantingOwnerIds: c.grantingOwnerIds }),
    ...(c.otherAccess === undefined ? {} : { otherAccess: c.otherAccess }),
  }));

export const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);
/** The owners are a set: their order says nothing (the API compares them so too). */
export const sameOwners = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** What one save of the editor works with: the form as the render that saves had it. */
export interface CourseWrite {
  basePath: string;
  course: Course | null;
  /** What the fields were last filled from. */
  stored: Course | null;
  version: number;
  state: 'draft' | 'published';
  ownerIds: readonly string[];
  createRef: RefObject<OpenCreate<CourseInput> | undefined>;
  lostRef: RefObject<LostSave<Course> | undefined>;
  guard: ReturnType<typeof useLeaveGuard>;
  isOpen: () => boolean;
  queryClient: QueryClient;
  t: TFunction<'courses'>;
  /** The server's state into the fields; with `keepTyped`, a field changed meanwhile stays. */
  take: (fresh: Course, fallbackVersion: number, keepTyped?: boolean) => void;
  /** A failed save as the user's sentences. */
  explain: (error: unknown) => string[];
  onCreated: (created: Course) => void;
  setStored: Dispatch<SetStateAction<Course | null>>;
  setVersion: Dispatch<SetStateAction<number>>;
  setOwnerIds: Dispatch<SetStateAction<readonly string[]>>;
  setServerNames: Dispatch<SetStateAction<ReadonlyMap<string, string>>>;
  setSending: Dispatch<SetStateAction<boolean>>;
  /** Opens the conflict dialog; `by`: who saved, as far as the refusal says. */
  metConflict: (by: SavedBy) => void;
  setFailures: Dispatch<SetStateAction<string[]>>;
}

const done = ({ isOpen }: CourseWrite, title: string, course: string) =>
  showToast({ tone: 'success', title, ...(isOpen() ? null : { description: course }) });

/** A new course takes its edit address. The shell leaves the focus and the scroll where the author has them. */
function moveTo({ basePath, guard, onCreated }: CourseWrite, created: Course, id: string) {
  onCreated(created);
  guard.replace(hrefs.edit(basePath, id), SAME_PAGE_STATE);
}

/** The create alone stored what the form holds. */
async function created(ctx: CourseWrite, current: Course, name: string) {
  done(ctx, ctx.t('courses:editor.created'), name);
  ctx.setSending(false);
  ctx.guard.saved();
  await reloadCourseLists(ctx.queryClient);
  if (!ctx.isOpen()) return;
  ctx.take(current, 1, true);
  moveTo(ctx, current, current.id ?? '');
}

/** #646: the create had other content: the editor goes over to that course, and the text is then stored over it. */
async function foundOlder(ctx: CourseWrite, made: Course) {
  await reloadCourseLists(ctx.queryClient);
  if (!ctx.isOpen()) return;
  ctx.setStored(made);
  ctx.setVersion(made.version!);
  ctx.setOwnerIds(made.ownerIds);
  ctx.setServerNames(courseNames(made));
  moveTo(ctx, made, made.id ?? '');
}

/** The text stored over a course: `over` is the version it was written over, `title` what is said about it. */
interface Saved {
  id: string;
  over: number;
  title: string;
  name: string;
}

async function saved(ctx: CourseWrite, course: Course, { id, over, title, name }: Saved) {
  // The fields take the server's state (e.g. which chapters the new owners own) in place: the focus stays put.
  ctx.take(course, over + 1, true);
  ctx.setSending(false);
  ctx.guard.saved();
  // The heading takes the answer: it must not show the old name while the course is read again.
  ctx.queryClient.setQueryData<Course>(editorQueryKey(getGetCourseQueryKey(id)), (old) =>
    old ? { ...old, name: course.name } : old,
  );
  done(ctx, title, name);
  // The listings and this course (its title and the groups its chapters are granted to).
  dropCourseCopies(ctx.queryClient, id);
  await reloadCourseLists(ctx.queryClient);
  await reloadCourse(ctx.queryClient, id);
}

type Failed = Extract<StoreOutcome<Course>, { sent: boolean }>;

/** Nothing was stored, or it is not known. `target`: the course the text was to be stored over, if there is one. */
function failed(ctx: CourseWrite, outcome: Failed, target: Course | null, name: string) {
  const { t } = ctx;
  const { error } = outcome;
  const conflicted = isApiError(error) && error.code === 'VERSION_CONFLICT';
  if (!ctx.isOpen()) {
    const texts = target?.id
      ? {
          notSaved: t('courses:left.notSaved'),
          saveUnknown: t('courses:left.saveUnknown'),
          saveConflict: t('courses:left.saveConflict'),
        }
      : {
          notSaved: t('courses:left.notCreated'),
          saveUnknown: t('courses:left.createUnknown'),
          saveConflict: t('courses:left.notCreated'),
        };
    warnLeftStore(outcome, texts, name);
  } else if (conflicted && target?.id) {
    // The typed text stays; the dialog offers the other editor's course.
    ctx.metConflict(savedBy(error));
    // The page's heading and the access panel follow the server; the fields do not. Not awaited: the save is over.
    void reloadCourse(ctx.queryClient, target.id);
  } else ctx.setFailures(ctx.explain(error));
}

export async function writeCourse(ctx: CourseWrite, input: CourseInput) {
  const { course, state, ownerIds } = ctx;
  // The course an earlier create without an answer turned out to have made, with other content (#646).
  let older: Course | undefined;
  /** The version the text was written over. */
  let over = 0;
  // The owners of an older create's course stay: the form has had no say in them.
  const owners = () => older?.ownerIds ?? ownerIds;
  const outcome = await storeItem<CourseInput, Course>({
    body: input,
    target: course ? { ...course, version: ctx.version } : undefined,
    state,
    memory: { create: ctx.createRef, lost: ctx.lostRef, unknownPublish: { current: undefined } },
    create: (body, key) => createCourse(body, { headers: { 'Idempotency-Key': key } }),
    read: (id) => getCourse(id),
    update: (id, { version, ...body }) => {
      over = version;
      const changed = !sameOwners(ownerIds, ctx.stored?.ownerIds ?? []);
      return updateCourse(id, { ...body, state, ...(changed ? { ownerIds: [...owners()] } : {}), version });
    },
    holds: (held) =>
      held.name === input.name &&
      (held.description ?? null) === input.description &&
      sameIds(
        toItems(held).map((c) => c.chapterId),
        input.chapterIds,
      ) &&
      sameOwners(held.ownerIds, owners()),
    // Over the version the create made: a later change by someone else is a conflict.
    onOlderCreate: (found, read) => {
      older = { ...read, version: found.version ?? 1 };
      return foundOlder(ctx, older);
    },
  });
  const target = course ?? older ?? null;
  if (!outcome.stored) return failed(ctx, outcome, target, input.name);
  // A repeated create: the course as read holds what others changed since.
  if (!target) return created(ctx, outcome.read ?? outcome.stored, input.name);
  const title = older ? ctx.t('courses:editor.created') : ctx.t('courses:editor.saved');
  await saved(ctx, outcome.stored, { id: target.id!, over, title, name: input.name });
}
