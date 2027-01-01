import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import {
  editorQuery,
  editorQueryKey,
  isApiError,
  MAX_SEARCH_TEXT,
  isServerFault,
  shortenQuery,
  type LostSave,
  type OpenCreate,
  useTakesLong,
  useAction,
  savedBy,
  type SavedBy,
} from '@mish/api-client';
import { useListChapters } from '@mish/api-client/chapters';
import {
  deleteCourse,
  getCourse,
  getGetCourseQueryKey,
  updateCourse,
  useGetCourse,
  type Course,
  type CourseInput,
} from '@mish/api-client/courses';
import { usePartialNote, useFormat, useTranslation } from '@mish/i18n';
import { confirmedWrite } from '@mish/access';
import { DeleteDialog } from '@mish/remote-kit/delete-dialog';
import { LeaveGuardDialog, useIsOpen, useLeaveGuard } from '@mish/ui/leave-guard';
import { SaveBar } from '@mish/ui/save-bar';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification, usePageRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { Skeleton } from '@mish/ui/skeleton';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { ConflictDialog } from './common/ConflictDialog';
import { dropCourseCopies, reloadCourse, reloadCourseGrants, reloadCourseLists } from './common/copies';
import { courseNames, sameIds, sameOwners, toItems, writeCourse } from './courseWrite';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from './common/problem';
import { SignedIn } from './common/SignedIn';
import { unanswered } from './common/unanswered';
import { useViewer } from './common/viewer';
import { useCourseGrants } from './courseGrants';
import { hrefs } from './routes';
import { ADD_CHAPTER_ID, ChapterOrder } from './ChapterOrder';
import { CourseAccess } from './CourseAccess';
import { CourseImpact } from './CourseImpact';
import { isCourseMissing, useCourseManager, useDebounced } from './manage';
import { gives, seenBy, MAX_COURSE_CHAPTERS, type EditorChapter } from './order';
import { OwnersSection, type StoredOwners } from './OwnersSection';
import styles from './courses.module.css';

/** The name field, as the reason in the save bar points at it. */
const NAME_ID = 'course-name';

// The search dialog (React Aria overlay) loads when the teacher first opens it, never with the page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/**
 * `/courses/new` (a new course, always a draft, published later in its editor; createCourse, PV-3) and
 * `/courses/:courseId/edit` (name, description, state, ordered chapters, co-owners, access, deleting). One page for
 * both, so that a create moves to the edit address with the form, and what is typed in it, still in place.
 */
export function CourseEditorPage(props: RemoteAppProps) {
  const { t } = useTranslation('courses');
  const { courseId } = useParams();
  return (
    <SignedIn Page={props.Page} title={courseId === undefined ? t('editor.createTitle') : t('editor.editTitle')}>
      <EditorLoader {...props} />
    </SignedIn>
  );
}

function EditorLoader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const { courseId } = useParams();
  // `form` keys the form: the same one when the course it created takes its edit address, a new one for any other
  // change of the address's course.
  const [shown, setShown] = useState<{ courseId: string | undefined; form: number; created: Course | null }>({
    courseId,
    form: 0,
    created: null,
  });
  if (shown.courseId !== courseId) {
    const own = shown.courseId === undefined && shown.created?.id === courseId;
    setShown({ courseId, form: own ? shown.form : shown.form + 1, created: own ? shown.created : null });
  }
  const query = useGetCourse(courseId ?? '', {
    query: {
      ...editorQuery(editorQueryKey(getGetCourseQueryKey(courseId ?? ''))),
      enabled: courseId !== undefined,
      // createCourse answers as getCourse does: nothing is read again, and no skeleton takes the form's place.
      initialData: shown.created?.id === courseId ? (shown.created ?? undefined) : undefined,
    },
  });
  const canManage = useCourseManager();
  // #443: after a pressed "Zkusit znovu" that brought the course, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && !query.data);
  if (courseId !== undefined && query.isPending)
    return (
      <Page title={t('editor.editTitle')}>
        <Skeleton label={t('page.loading')} rows={6} />
      </Page>
    );
  // Once the course is read, a later read that fails never takes the form and its typed text away (#635).
  if (courseId !== undefined && (!query.data || !canManage(query.data))) {
    if (query.isError && isCourseMissing(query.error))
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          focusHeading
          classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
          back={[{ to: hrefs.list(basePath), label: t('page.backToList') }]}
        />
      );
    // #993: a teacher reads another's course but does not edit it: the card of the chapter and the model.
    if (!query.isError)
      return (
        <StatePage
          Page={Page}
          kind="forbidden"
          title={t('editor.notOwner.title')}
          focusHeading
          text={t('editor.notOwner.text')}
          actions={
            <Link className={linkButtonClass('primary')} to={hrefs.detail(basePath, courseId)}>
              {t('editor.notOwner.back')}
            </Link>
          }
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('page.failedTitle')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('retry')}
            </Button>
            <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
              {t('page.backToList')}
            </Link>
          </>
        }
        error={query.error}
      />
    );
  }
  // #385: never keyed by the course's version: an own save must not remount the form (and the page with
  // it), or the focus falls from "Uložit kurz" to <body> and the names of co-owners picked here are lost. The form
  // takes the server's state itself – from the save's answer, or from the conflict's read (never a silent overwrite).
  return (
    <EditorForm
      key={shown.form}
      {...props}
      course={courseId === undefined ? null : query.data!}
      onCreated={(created) => setShown((now) => ({ ...now, created }))}
    />
  );
}

/** What a save sends, or what the server holds: the fields are unsaved when they differ from it. */
interface Values {
  name: string;
  description: string;
  state: 'draft' | 'published';
  chapterIds: readonly string[];
  ownerIds: readonly string[];
}

const valuesOf = (course: Course | null): Values => ({
  name: course?.name ?? '',
  description: course?.description ?? '',
  state: course?.state ?? 'draft',
  chapterIds: toItems(course).map((c) => c.chapterId),
  ownerIds: course?.ownerIds ?? [],
});

/** What the save button does, said by the stored state and the chosen one (NAV-028). */
function SaveWords({ stored, chosen }: { stored: Values['state'] | undefined; chosen: Values['state'] }) {
  const { t } = useTranslation('courses');
  if (stored === 'published') return t('editor.save');
  return chosen === 'published' ? t('editor.publish') : t('editor.saveDraft');
}

/** A failed save as the user's sentences: field errors (422 `errors[]`, 400 on `/ownerIds`), lost answers. */
function useSaveErrors() {
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  return (
    error: unknown,
    chapters: readonly EditorChapter[],
    ownerIds: readonly string[],
    ownerName: (id: string) => string,
  ): string[] => {
    if (!isApiError(error)) return [problemText(error)];
    if (error.code === 'NOT_SAVED') return [t('editor.notSaved.text')];
    if (error.code === 'SAVE_UNKNOWN')
      return [isServerFault(error) ? t('common:saveServerFault') : t('editor.saveUnknown.text')];
    if (error.code === 'CREATE_UNKNOWN') return [t('editor.createUnknown.text')];
    if (error.code === 'CREATE_STALE') return [t('editor.createStale.text')];
    const indexAt = (pointer: string | undefined, prefix: string) => {
      const match = pointer?.match(new RegExp(`^/${prefix}/(\\d+)$`));
      return match ? Number(match[1]) : -1;
    };
    if (error.status === 400 && error.errors?.some((e) => e.pointer?.startsWith('/ownerIds')))
      return [t('errors.LAST_OWNER')];
    if (error.status !== 422 || !error.errors?.length) return [problemText(error)];
    return error.errors.map((e) => {
      switch (e.code) {
        case 'CHAPTER_NOT_FOUND':
          return t('errors.CHAPTER_NOT_FOUND', {
            name: chapters[indexAt(e.pointer, 'chapterIds')]?.name ?? t('common.unnamed'),
          });
        case 'CHAPTER_NOT_SHARED':
          return t('errors.CHAPTER_NOT_SHARED', {
            name: chapters[indexAt(e.pointer, 'chapterIds')]?.name ?? t('common.unnamed'),
          });
        case 'OWNER_NOT_TEACHER':
          return t('errors.OWNER_NOT_TEACHER', { name: ownerName(ownerIds[indexAt(e.pointer, 'ownerIds')] ?? '') });
        default:
          return problemText(error);
      }
    });
  };
}

function EditorForm({
  Page,
  basePath,
  course,
  onCreated,
}: RemoteAppProps & { course: Course | null; onCreated: (created: Course) => void }) {
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const saveErrors = useSaveErrors();
  const viewer = useViewer();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // #584: a request can outlive the page. Its end then moves nobody, and a message with the course's name says it.
  const isOpen = useIsOpen();
  const editing = course !== null;
  // What the fields were last filled from; fields that differ from it are unsaved changes.
  const [stored, setStored] = useState(course);
  const [name, setName] = useState(course?.name ?? '');
  const [description, setDescription] = useState(course?.description ?? '');
  const [state, setState] = useState<'draft' | 'published'>(course?.state ?? 'draft');
  const [chapters, setChapters] = useState<readonly EditorChapter[]>(() => toItems(course));
  const [ownerIds, setOwnerIds] = useState<readonly string[]>(course?.ownerIds ?? []);
  // The version the next save expects: the loaded one, or the other editor's after a conflict (never a silent overwrite).
  const [version, setVersion] = useState(course?.version ?? 1);
  // Owners' names from the server (#431): the loaded course's, then each save's or conflict read's answer.
  const [serverNames, setServerNames] = useState<ReadonlyMap<string, string>>(() => courseNames(course));
  // Over them, the names this page knows itself: the viewer and the teachers picked here (not yet saved as owners).
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => {
    const known = new Map<string, string>();
    if (viewer.user) known.set(viewer.user.id, viewer.user.name ?? viewer.user.id);
    return known;
  });
  const [nameError, setNameError] = useState('');
  // Counts the saves refused for the name: each takes the keyboard to the reason in the bar.
  const [refused, setRefused] = useState(0);
  const reasonRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refused > 0) reasonRef.current?.focus();
  }, [refused]);
  const [failures, setFailures] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const removal = useAction();
  const busy = saving || removal.pending !== null;
  /** #715: a save is on its way until the server has answered; `busy` also covers the reading after it. */
  const [sending, setSending] = useState(false);
  /** Known at once, before the next render: Enter in a field submits while the button is busy. */
  const savingRef = useRef(false);
  // What the running create or save has sent.
  const [sent, setSent] = useState<Values | null>(null);
  const [picking, setPicking] = useState(false);
  // A create or a save without an answer: the next submit finds out what happened before it sends more (#635, #646).
  const createRef = useRef<OpenCreate<CourseInput>>(undefined);
  const lostRef = useRef<LostSave<Course>>(undefined);
  const [conflict, setConflict] = useState(false);
  const [conflictBy, setConflictBy] = useState(() => savedBy(undefined));
  const metConflict = (by: SavedBy) => {
    setConflictBy(by);
    setConflict(true);
  };
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [storingOwners, setStoringOwners] = useState(false);
  const { grants, fresh: freshGrants, targetList } = useCourseGrants(course?.id);
  const [now] = useState(() => Date.now());
  const format = useFormat();
  const ownerName = (id: string) => names.get(id) ?? serverNames.get(id) ?? t('owners.unknown', { tail: id.slice(-6) });
  // ADR 0010 R100 (CRS-035): the grant an admin makes reaches every chapter of the course, so for an admin no chapter
  // is marked; a teacher's grants reach the chapters she owns or has a right to.
  const reachesAll = viewer.isAdmin;

  const differs = (from: Values) =>
    name.trim() !== from.name.trim() ||
    description.trim() !== from.description.trim() ||
    state !== from.state ||
    !sameIds(
      chapters.map((c) => c.chapterId),
      from.chapterIds,
    ) ||
    !sameOwners(ownerIds, from.ownerIds);
  // While a create or a save runs, only what was typed since it was sent would be lost. A delete loses nothing more.
  const unsaved = busy ? !deleting && sent !== null && differs(sent) : differs(valuesOf(stored));
  // Not before the redirect after a delete either.
  const guard = useLeaveGuard(unsaved, navigate, sending, conflict);
  const takesLong = useTakesLong(sending);

  const reload = async () => {
    if (!course?.id) return;
    await reloadCourse(queryClient, course.id);
  };

  /**
   * The owners are stored at once, over the saved content: what is typed in the form and not saved stays unsaved.
   */
  const storeOwners = async (next: readonly string[]): Promise<StoredOwners> => {
    if (!stored?.id || savingRef.current) return { ok: false, closed: true };
    if (!navigator.onLine) return { ok: false, error: t('left.offline') };
    const id = stored.id;
    const leaves = !viewer.isAdmin && !next.includes(viewer.user?.id ?? '');
    let result: StoredOwners = { ok: true };
    let read: Course | undefined;
    const applied = (fresh: Course) => {
      // Someone else may have written too, if only a read tells: the old version then makes the next save say so.
      if (fresh.version === version + 1) setVersion(fresh.version);
      setStored((old) => old && { ...old, ownerIds: fresh.ownerIds, owners: fresh.owners });
      setOwnerIds(fresh.ownerIds);
      setServerNames(courseNames(fresh));
      const reach = new Map(toItems(fresh).map((c) => [c.chapterId, c.grantingOwnerIds]));
      setChapters((current) =>
        current.map((c) => {
          const owners = reach.get(c.chapterId);
          return owners === undefined ? c : { ...c, grantingOwnerIds: owners };
        }),
      );
    };
    savingRef.current = true;
    setStoringOwners(true);
    dropCopies();
    try {
      await confirmedWrite<Course>({
        send: () =>
          updateCourse(id, {
            name: stored.name ?? '',
            description: stored.description ?? null,
            state: stored.state,
            chapterIds: [...stored.chapterIds],
            ownerIds: [...next],
            version,
          }),
        holds: async () => {
          // eslint-disable-next-line mish/no-dropped-rejection -- without the course the outcome is said to be unknown
          read = await getCourse(id).catch(() => undefined);
          return !!read && sameOwners(read.ownerIds, next);
        },
        done: async (answer) => {
          const fresh = 'value' in answer ? answer.value : read!;
          if (leaves) {
            guard.saved();
            showToast({
              tone: 'info',
              title: t('owners.left'),
              description: t('owners.leftText', { name: stored.name ?? '' }),
            });
            if (isOpen()) void navigate(hrefs.list(basePath));
          } else applied(fresh);
          await reloadCourseLists(queryClient);
          if (!leaves) await reloadCourse(queryClient, id);
        },
        refused: (error) => {
          if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
            result = { ok: false, closed: true };
            metConflict(savedBy(error));
            void reload();
          } else result = { ok: false, error: saveErrors(error, chapters, next, ownerName).join(' ') };
        },
        unknown: () => {
          result = { ok: false, error: `${t('owners.unknownResult')}. ${t('left.checkState')}` };
        },
      });
    } finally {
      savingRef.current = false;
      setStoringOwners(false);
    }
    return result;
  };

  const savedIds = stored?.chapterIds ?? [];
  const seen = (chapter: EditorChapter) =>
    seenBy(chapter, { grants: freshGrants, saved: savedIds, published: stored?.state === 'published', now });

  /** What removing a chapter takes from students once the course is saved; null = nothing, it is a change of the form. */
  const removalWarning = (chapter: EditorChapter): string[] | null => {
    // Nobody reads a draft.
    if (!savedIds.includes(chapter.chapterId) || chapter.state === 'draft') return null;
    const later = t('editor.chapters.removeDialog.later');
    const published = stored?.state === 'published';
    const gone = published ? [t('editor.chapters.removeDialog.gone')] : [];
    if (!freshGrants) return [...gone, t('editor.chapters.removeDialog.access'), later];
    const given = gives(chapter, freshGrants, now);
    // Students may read it by its own access, which is not read here: it leaves the course for them too.
    const leaves = published ? [t('editor.chapters.removeDialog.leaves')] : [];
    if (given.when === 'never') return published ? [...leaves, later] : null;
    return [
      ...(given.when === 'now'
        ? [...gone, t('editor.chapters.removeDialog.access')]
        : [...leaves, t('editor.chapters.removeDialog.accessLater', { date: format.date(given.from) })]),
      t('editor.chapters.removeDialog.targets', { targets: targetList(given.grants) }),
      later,
    ];
  };

  const deleteGoes = () => {
    const course = t('editor.delete.goes.course');
    if (!freshGrants) return [course, t('editor.delete.goes.accessUnknown')];
    const given = (stored?.chapters ?? []).map((c) => ({
      name: `„${c.name.trim() || t('common.unnamed')}“`,
      ...gives(c, freshGrants, now),
    }));
    const current = given.filter((c) => c.when === 'now');
    const later = given.flatMap((c) => (c.when === 'later' ? [c] : []));
    const names = (of: readonly { name: string }[]) => of.map((c) => c.name).join(', ');
    const from = later.map((c) => c.from).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    return [
      course,
      ...(freshGrants.length ? [t('editor.delete.goes.grants', { targets: targetList(freshGrants) })] : []),
      ...(current.length ? [t('editor.delete.goes.access', { names: names(current) })] : []),
      ...(from ? [t('editor.delete.goes.accessLater', { date: format.date(from), names: names(later) })] : []),
    ];
  };

  /**
   * The server's state of the course into the fields (after a create or a save, or the other editor's once the author
   * asks for it after a conflict). After a create or a save (`keepTyped`), a field changed while the request ran stays as it is.
   */
  const take = (fresh: Course, fallbackVersion: number, keepTyped = false) => {
    // `sent` = the field as this render had it, which is what the save sent.
    const unlessTyped =
      <T,>(sent: T, next: T) =>
      (now: T) =>
        keepTyped && now !== sent ? now : next;
    setStored(fresh);
    // Its chapters may differ from those the grants were read for.
    if (fresh.id) void reloadCourseGrants(queryClient, fresh.id);
    setName(unlessTyped(name, fresh.name ?? ''));
    setDescription(unlessTyped(description, fresh.description ?? ''));
    setState(unlessTyped(state, fresh.state));
    setChapters(unlessTyped(chapters, toItems(fresh)));
    setOwnerIds(unlessTyped(ownerIds, fresh.ownerIds));
    setServerNames(courseNames(fresh));
    setVersion(fresh.version ?? fallbackVersion);
  };

  const done = (title: string, course: string) =>
    showToast({ tone: 'success', title, ...(isOpen() ? null : { description: course }) });

  const dropCopies = () => dropCourseCopies(queryClient, course?.id);

  const save = async () => {
    if (savingRef.current) return;
    // Already created: only the page has not taken the course's address yet.
    if (!course && stored) return;
    const trimmed = name.trim();
    setNameError('');
    setFailures([]);
    if (!trimmed) {
      setNameError(t('editor.nameRequired'));
      return setRefused((count) => count + 1);
    }
    // #635: a save without a change does nothing.
    if (course && !lostRef.current && !differs(valuesOf(stored))) return;
    const input: CourseInput = {
      name: trimmed,
      description: description.trim() || null,
      chapterIds: chapters.map((c) => c.chapterId),
    };
    savingRef.current = true;
    setSaving(true);
    setSending(true);
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    dropCopies();
    setSent({ name: trimmed, description: description.trim(), state, chapterIds: input.chapterIds, ownerIds });
    try {
      await writeCourse(
        {
          basePath,
          course,
          stored,
          version,
          state,
          ownerIds,
          createRef,
          lostRef,
          guard,
          isOpen,
          queryClient,
          t,
          take,
          onCreated,
          setStored,
          setVersion,
          setOwnerIds,
          setServerNames,
          setSending,
          metConflict,
          setFailures,
          explain: (error) => saveErrors(error, chapters, ownerIds, ownerName),
        },
        input,
      );
    } finally {
      savingRef.current = false;
      setSending(false);
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!course?.id) return;
    setDeleteError('');
    try {
      await deleteCourse(course.id);
      dropCopies();
      done(t('editor.delete.done'), course.name ?? '');
      await reloadCourseLists(queryClient);
      if (isOpen()) void navigate(hrefs.list(basePath));
    } catch (error) {
      if (!isOpen()) {
        const title = unanswered(error) ? t('left.deleteUnknown') : t('left.notDeleted');
        showToast({ tone: 'warning', title, description: course.name ?? '' });
      }
      // #638: without an answer the course may be deleted all the same.
      setDeleteError(unanswered(error) ? `${t('left.deleteUnknown')}. ${t('left.checkState')}` : problemText(error));
    }
  };

  const full = chapters.length >= MAX_COURSE_CHAPTERS;
  // Its own title, not the course page's (a unique document title per route, WCAG 2.4.2): "Úprava kurzu: <název>".
  const title = editing
    ? t('editor.editNamed', { name: course.name?.trim() || t('common.unnamed') })
    : t('editor.createTitle');
  // The way back stands where "Zrušit" would (#660); it asks before leaving like any link.
  // A new course keeps the way back in sight, also once it is stored: the keyboard may be on it by then.
  const [backStays] = useState(() => !course?.id);
  const backAction = {
    id: 'back',
    label: t('page.backToList'),
    onAction: () => guard.go(hrefs.list(basePath)),
    control: (
      <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
        {t('page.backToList')}
      </Link>
    ),
  };
  const openAction = (id: string) => ({
    id: 'open',
    label: t('editor.open'),
    onAction: () => guard.go(hrefs.detail(basePath, id)),
    control: (
      <Link className={linkButtonClass('secondary')} to={hrefs.detail(basePath, id)}>
        {t('editor.open')}
      </Link>
    ),
  });
  return (
    <Page title={title}>
      <div className={styles.page}>
        <form
          className={styles.editorForm}
          noValidate
          aria-labelledby="course-form-title"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className={styles.editorColumns}>
            <div className={styles.card}>
              <h2 id="course-form-title" className={styles.cardTitle}>
                {t('editor.basics')}
              </h2>
              <div className={styles.form}>
                <div id={NAME_ID} ref={nameRef}>
                  <TextField
                    label={t('editor.name')}
                    value={name}
                    onChange={(value) => {
                      setName(value);
                      setNameError('');
                    }}
                    isRequired
                    maxLength={200}
                    {...(nameError ? { errorMessage: nameError, isInvalid: true } : {})}
                  />
                </div>
                <TextField
                  label={t('editor.description')}
                  value={description}
                  onChange={setDescription}
                  maxLength={2000}
                  multiline
                  rows={4}
                />
                {editing ? (
                  <Select
                    label={t('editor.state')}
                    placeholder={t('editor.state')}
                    description={t('editor.stateHelp')}
                    options={[
                      { id: 'draft', label: t('state.draft') },
                      { id: 'published', label: t('state.published') },
                    ]}
                    value={state}
                    onChange={(key) => setState(key === 'published' ? 'published' : 'draft')}
                  />
                ) : (
                  <p className={styles.muted}>{t('editor.draftNote')}</p>
                )}
              </div>
            </div>

            <section className={styles.card} aria-labelledby="course-chapters-title">
              <h2 id="course-chapters-title" className={styles.cardTitle}>
                {t('editor.chapters.title', { count: chapters.length })}
              </h2>
              <p className={styles.muted}>{viewer.isAdmin ? t('foreign.helpAdmin') : t('foreign.help')}</p>
              <ChapterOrder
                items={chapters}
                viewerId={viewer.user?.id}
                reachesAll={reachesAll}
                seen={seen}
                removalWarning={removalWarning}
                removalImpact={(chapterId) =>
                  course?.id ? <CourseImpact courseId={course.id} chapterId={chapterId} /> : null
                }
                onChange={setChapters}
              />
              <div className={styles.actions}>
                <Button id={ADD_CHAPTER_ID} variant="secondary" isDisabled={full} onPress={() => setPicking(true)}>
                  {t('editor.chapters.add')}
                </Button>
                {full ? (
                  <p className={styles.muted}>{t('editor.chapters.full', { max: MAX_COURSE_CHAPTERS })}</p>
                ) : null}
              </div>
            </section>
          </div>

          {/* After everything it saves; the access below is stored at once and the delete is no save. */}
          <SaveBar
            label={t('editor.bar')}
            status={editing && unsaved ? <span>{t('editor.dirty')}</span> : null}
            notices={
              takesLong || nameError || failures.length > 0 ? (
                <>
                  {nameError ? (
                    <div ref={reasonRef} tabIndex={-1}>
                      <Notification tone="danger" title={editing ? t('left.notSaved') : t('left.notCreated')}>
                        {/* A link for where it leads: to the field, without an address of its own. */}
                        <a
                          className={styles.reason}
                          href={`#${NAME_ID}`}
                          onClick={(event) => {
                            event.preventDefault();
                            const field = nameRef.current?.querySelector('input');
                            field?.focus();
                            field?.scrollIntoView?.({ block: 'center' });
                          }}
                        >
                          {nameError}
                        </a>
                      </Notification>
                    </div>
                  ) : null}
                  {takesLong ? (
                    <Notification tone="warning" title={t('common:save.slow.title')}>
                      <p>{t('common:save.slow.text')}</p>
                    </Notification>
                  ) : null}
                  {failures.length > 0 ? (
                    <div role="alert" className={styles.error}>
                      {failures.map((failure) => (
                        <p key={failure}>{failure}</p>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null
            }
            more={[{ ...backAction, inMenu: !backStays }, ...(course?.id ? [openAction(course.id)] : [])]}
          >
            <Button
              type="submit"
              isDisabled={storingOwners}
              isPending={busy && !deleting}
              pendingLabel={t('editor.pending')}
            >
              <SaveWords stored={stored?.state} chosen={state} />
            </Button>
          </SaveBar>
        </form>

        {/* People and access: apart from the content, and stored at once. */}
        {editing && course.id ? (
          <>
            <p className={`${styles.atOnce} ${styles.apart}`}>{t('people.stored')}</p>
            <OwnersSection
              ownerIds={ownerIds}
              ownerName={ownerName}
              viewerId={viewer.user?.id ?? ''}
              viewerAdmin={viewer.isAdmin}
              unsaved={unsaved}
              ownGrants={grants.isError ? undefined : grants.data?.some((g) => g.creatorId === viewer.user?.id)}
              disabled={busy || storingOwners}
              store={storeOwners}
              onNamed={(id, label) => setNames((current) => new Map(current).set(id, label))}
            />
            <CourseAccess
              courseId={course.id}
              draft={stored?.state === 'draft'}
              chapters={course.chapters ?? []}
              groupsHref={hrefs.groups(basePath)}
              onChanged={() => void reload()}
            />
          </>
        ) : null}

        {course?.id ? (
          <div className={`${styles.actions} ${styles.apart}`}>
            <Button
              variant="quiet"
              onPress={() => {
                setDeleteError('');
                setDeleting(true);
              }}
            >
              {t('editor.delete.button')}
            </Button>
          </div>
        ) : null}
      </div>

      {picking ? (
        <ChapterPicker
          viewerId={viewer.user?.id}
          reachesAll={reachesAll}
          taken={chapters}
          onClose={() => setPicking(false)}
          onPick={(chapter) => {
            setChapters((current) =>
              current.some((c) => c.chapterId === chapter.chapterId) ? current : [...current, chapter],
            );
            setPicking(false);
          }}
        />
      ) : null}

      <ConflictDialog
        isOpen={conflict}
        onClose={() => setConflict(false)}
        read={() => getCourse(course!.id!)}
        apply={(fresh) => {
          take(fresh, version);
          setFailures([]);
          void reload();
        }}
        texts={{
          title: t('editor.conflict.title'),
          text: t('editor.conflict.text', { ...conflictBy }),
          note: t('editor.conflict.reloadNote'),
          back: t('editor.conflict.back'),
          reload: t('editor.conflict.reload'),
          close: t('editor.conflict.close'),
          loading: t('page.loading'),
        }}
      />

      <DeleteDialog
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        title={t('editor.delete.title', { name: course?.name ?? '' })}
        confirmLabel={t('editor.delete.confirm')}
        isPending={busy && deleting}
        onConfirm={() => void removal.run(remove)}
        goes={deleteGoes()}
        stays={[t('editor.delete.stays.chapters'), t('editor.delete.stays.results')]}
      >
        {deleting && course?.id ? <CourseImpact courseId={course.id} chapters={stored?.chapters ?? []} /> : null}
        <p>{t('editor.delete.forGood')}</p>
        {deleteError ? <p role="alert">{deleteError}</p> : null}
      </DeleteDialog>

      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('editor.leave.title')}
        text={t('editor.leave.text')}
        closeLabel={t('editor.leave.close')}
        stayLabel={t('editor.leave.stay')}
        leaveLabel={t('editor.leave.leave')}
        onStay={guard.stay}
        onLeave={guard.leave}
        {...(sending
          ? {
              title: t('common:save.leave.title'),
              text: t('common:save.leave.text'),
              leaveLabel: t('common:save.leave.leave'),
            }
          : {})}
      />
    </Page>
  );
}

/**
 * Picking a chapter for the course (ADR 0010 R101, SRC-026): only what the viewer may add – her own chapters and the
 * ones shared with her ("moje + sdílené se mnou", `listChapters?shareable=true`); an admin any chapter. Searched by
 * name on the server; the ones already in the course are left out. A shared chapter says whose it is ("Sdílí …").
 */
function ChapterPicker({
  viewerId,
  reachesAll,
  taken,
  onPick,
  onClose,
}: {
  viewerId: string | undefined;
  reachesAll: boolean;
  taken: readonly EditorChapter[];
  onPick: (chapter: EditorChapter) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const partialNote = usePartialNote();
  const [query, setQuery] = useState('');
  // #409: listChapters `name` is queryText(200) on the server; cut at a whole word, silently (a picker's search).
  const search = useDebounced(shortenQuery(query, MAX_SEARCH_TEXT).text);
  const found = useListChapters(
    { size: 50, sortBy: 'name', sortDir: 'asc', shareable: true, ...(search ? { name: search } : {}) },
    { query: { placeholderData: keepPreviousData } },
  );
  const chosen = new Set(taken.map((c) => c.chapterId));
  const candidates = (found.data?.elements ?? []).filter((c) => c.id && !chosen.has(c.id));
  // "Sdílí {vlastník}": the owner's name is the author's when she still owns it (the list carries no owner's name).
  const sharedBy = (c: (typeof candidates)[number]) =>
    c.myRight === 'share' || c.myRight === 'edit'
      ? c.creatorName && c.creatorId === c.ownerId
        ? t('picker.sharedBy', { name: c.creatorName })
        : t('picker.shared')
      : null;
  const describe = (c: (typeof candidates)[number]) =>
    [c.state === 'draft' ? t('state.draft') : null, sharedBy(c)].filter(Boolean).join(' · ');
  const items = candidates.map((c) => ({
    id: c.id ?? '',
    label: c.name?.trim() || t('common.unnamed'),
    ...(describe(c) ? { secondary: describe(c) } : {}),
  }));
  const note = partialNote('chapters', found.data, candidates.length);
  // Every chapter found is in the course already: that is said instead of "0 of N" (#719), or of "none matches" (#724).
  const allTaken = candidates.length === 0 && (found.data?.elements.length ?? 0) > 0;
  return (
    <LazySection onClose={onClose} fallback={null}>
      <SelectDialog
        isOpen
        onOpenChange={(open) => (open ? undefined : onClose())}
        title={t('picker.title')}
        closeLabel={t('picker.close')}
        searchLabel={t('picker.search')}
        items={items}
        onSelect={(id) => {
          const chapter = candidates.find((c) => c.id === id);
          if (!chapter?.id) return;
          onPick({
            chapterId: chapter.id,
            name: chapter.name?.trim() || t('common.unnamed'),
            state: chapter.state ?? 'draft',
            // Hers or shared with her (the list holds nothing else), so her grants reach it; an admin's reach all.
            ...(reachesAll || viewerId === undefined ? {} : { grantingOwnerIds: [viewerId] }),
          });
        }}
        onSearchChange={setQuery}
        cancelLabel={t('picker.cancel')}
        confirmLabel={t('picker.pick')}
        listLabel={t('picker.list')}
        resultCount={(count) => (allTaken ? t('picker.allTaken.title') : t('picker.count', { count }))}
        note={allTaken ? undefined : note}
        empty={
          found.isError
            ? { title: t('picker.error'), description: problemText(found.error) }
            : allTaken
              ? {
                  title: t('picker.allTaken.title'),
                  description: note ? t('picker.allTaken.text') : t('picker.allTaken.textWhole'),
                }
              : {
                  title: t('picker.empty.title'),
                  description: reachesAll ? t('picker.empty.text') : t('picker.empty.textShared'),
                }
        }
        hint={reachesAll ? t('picker.hint') : t('picker.hintShared')}
      />
    </LazySection>
  );
}
