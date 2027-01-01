import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { isApiError, useDropGone } from '@mish/api-client';
import { useGetChapter, useGetChapterReadingProgress, type Chapter } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef } from '@mish/content';
import { ContentView } from '@mish/content/react';
import { renderChapterImage } from '../common/ChapterImageById';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification, usePageRetryFocus, useRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import { PAGE_TITLE_ID, useHeadingFocusWhen } from '@mish/ui/page';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { COURSE_PARAM, hrefs, SUBCHAPTER_PARAM } from '../routes';
import { courseHref } from '@mish/course-context';
import { areaColorOf, shownAreaColor } from './areaColor';
import { ChangeOwner } from './ChangeOwner';
import { NoReaderNote } from './NoReaderNote';
import NextInCourse from './NextInCourse';
import { ReaderColumns, useSceneSize } from './ReaderColumns';
import { Scene } from './Scene';
import { searchQuery } from './search';
import { readingSteps, resumeStepId, stepIndexOf, subchapterCount, subchapterNumber, type ReadingStep } from './steps';
import { STEP_CONTENT_ATTR, useChapterSearch } from './useChapterSearch';
import { STEP_END_ATTR, useReadingProgress } from './useReadingProgress';
import { useFloatingNav, useWideLayout } from './useFloatingNav';
import { useLearning } from './useLearning';
import { useStepArea } from './useStepArea';
import { useAreaMarks } from './useAreaMarks';
// PV-13: "Kapitola už není dostupná" is part of this (lazy) reader chunk, not a chunk of its own: it is a few hundred
// bytes, and every chunk costs the chapters remoteEntry a hash entry (~16 B gzip of the ~160 B left, PV-13.md).
import Unavailable from './Unavailable';
import styles from './Reader.module.css';
import slot from '../SceneSlot.module.css';

/** Id of the subchapter text: the focus target after moving to the introduction (URL fragment). */
const TEXT_ID = 'chapter-text';

/**
 * #249: where the keyboard and screen reader land after moving to a step: its heading (ContentView's `content-` ids),
 * the text for the introduction (it has no heading of its own). The shell scrolls to it only when it is off screen.
 */
const stepTarget = (step: ReadingStep): string => (step.id ? `content-${step.id}` : TEXT_ID);

// The search field of "Obsah kapitoly" (React Aria text field) loads when the panel first opens.
const TextField = lazyRetry(() => import('@mish/ui/text-field').then((m) => ({ default: m.TextField })));
// "Ověřte si znalosti" (M3-10) is its own chunk, after the text: the reader's first load does not grow.
const QuizSection = lazyRetry(() => import('./QuizSection'));
// "Zpřístupnění" (V11-8) is a chunk only the chapter's owner teacher and an admin download.
const AccessPanel = lazyRetry(() => import('./AccessPanel'));
const ReachPanel = lazyRetry(() => import('./ReachPanel')); // AN-5, same audience
const CollaboratorsPanel = lazyRetry(() => import('./CollaboratorsPanel')); // ADR 0010 R103, same audience

const NO_AREAS = { modelId: '', areas: [] as readonly ViewerArea[] };

/** A chapter that is not there for this reader: unknown, a draft for a student (D7), or a malformed id. */
/** The query with `?subchapter=` set to `stepId`; the other params (`?course=` of a course, PV-4) stay. */
const withStep = (params: URLSearchParams, stepId: string) => {
  const next = new URLSearchParams(params);
  next.set(SUBCHAPTER_PARAM, stepId);
  return next.toString();
};
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);
/** A later call for a chapter that was open says it is gone (deleted, or the access ended: D7 answers 404). */
export const isGone = (error: unknown) => isApiError(error) && [403, 404, 410].includes(error.status);

/** `/chapters/:chapterId`: reading a chapter (#25, #48, #50, boards KDetail, KStavy, KDetailMobil). */
export function ChapterReaderPage(props: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    // Not the listing's title: every page has its own (#39), also before the chapter's name is known.
    <SignedIn Page={props.Page} title={t('reader.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const { chapterId = '' } = useParams();
  // CH-031: where the chapter opens is decided by the progress, which is asked for *together with* the chapter (not
  // after it), so resuming costs no extra round trip before the first block (LCP). Not asked for when the URL names a step.
  const [params] = useSearchParams();
  const [anchoredAtOpen] = useState(() => params.has(SUBCHAPTER_PARAM));
  // #234: when this visit began; progress cached before it (the last visit's) never decides where the chapter opens.
  const [visitStart] = useState(() => Date.now());
  useGetChapterReadingProgress(chapterId, { query: { enabled: !anchoredAtOpen && chapterId !== '', retry: false } });
  // A missing chapter will not appear by asking again, an outage may pass: the shell's default retry (#410).
  const query = useGetChapter(chapterId);
  // PV-13: a call made while reading (the progress) says 404: the chapter is read again, and its own answer decides
  // (one source of truth; a stray 404 of another call never closes a chapter that is still there).
  const { refetch } = query;
  const onGone = useCallback(() => void refetch(), [refetch]);
  // #443: after a pressed "Zkusit znovu" that brought the chapter, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>. Not on the skeleton Resume may show first (it is a page of its own, gone
  // with its h1 once the reading starts): `reading` says the reading page is on screen.
  const [reading, setReading] = useState(false);
  const [decidedId, setDecidedId] = useState<string>();
  const retryFocus = usePageRetryFocus(reading, query.isError);
  // Another chapter decides for itself, and so does this one when the reader comes back to it.
  if (decidedId !== undefined && decidedId !== chapterId) setDecidedId(undefined);
  // #389: read in a course (`?course=`): the pages below lead back to it. Only the URL's course (the one the reader
  // came from); whether the chapter exists is never told (D7): the same text for a chapter removed, withdrawn or
  // unknown.
  const courseId = params.get(COURSE_PARAM) || null;

  // #638: once said to be gone, a later outage must not show the old copy again. `openedId` keeps what the copy said:
  // the chapter was open here, so its being gone has its own page.
  const gone = query.isError && isGone(query.error);
  useDropGone(query.queryKey, gone);
  const [openedId, setOpenedId] = useState('');
  if (query.data !== undefined && openedId !== chapterId) setOpenedId(chapterId);
  const chapter = useVersionAfterDialog(query.data);
  // #756: a chapter that is not there, opened directly: the keyboard is on the heading that says so.
  useHeadingFocusWhen(openedId !== chapterId && !query.data && query.isError && isMissing(query.error), chapterId);

  if (query.isPending)
    return (
      <Page title={t('reader.title')}>
        <Skeleton label={t('reader.loading')} rows={6} variant="text" />
      </Page>
    );
  // The chapter was open and reading it again says it is gone (after a refetch, or a 404 of the progress): its own page.
  if (openedId === chapterId && gone)
    return <Unavailable Page={Page} basePath={basePath} courseId={courseId} error={query.error} />;
  // #638: any other later read that fails keeps the open chapter.
  if (query.isError && !query.data) {
    // One page for "not there" (D7: nothing about whether it exists), the problem's catalogue text otherwise.
    if (isMissing(query.error))
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
          back={[
            // #389: in a course the way back to it comes first.
            ...(courseId ? [{ to: courseHref(courseId), label: t('reader.course.back') }] : []),
            { to: hrefs.list(basePath), label: t('reader.backToList') },
          ]}
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('reader.error.title')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('common.retry')}
            </Button>
            {courseId ? (
              <Link className={linkButtonClass('secondary')} to={courseHref(courseId)}>
                {t('reader.course.back')}
              </Link>
            ) : null}
            <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
              {t('reader.backToList')}
            </Link>
          </>
        }
        error={query.error}
      />
    );
  }
  const shown = chapter ?? query.data;
  // Another chapter or a new version remounts the reader (its search ranges point into the rendered text).
  return (
    <Resume
      key={`${shown.id}:${shown.version}`}
      {...props}
      chapter={shown}
      visitStart={visitStart}
      onChanged={() => void query.refetch()}
      onGone={onGone}
      onReading={setReading}
      decidedId={decidedId}
      onDecided={setDecidedId}
    />
  );
}

/** A modal dialog of `@mish/ui`, or one on its way; not a toast or a bubble of the tour, which have the role too. */
const OPEN_DIALOG = '[data-mish-dialog]';

/** How long after a restart for a new version the keyboard is looked after: the new page draws what it has at once. */
const FOLLOW_MS = 3_000;

/** A control's name: its `aria-label`, its text, or its `<label>`. */
const nameOf = (element: Element): string =>
  element.getAttribute('aria-label') ||
  element.textContent ||
  Array.from((element as HTMLInputElement).labels ?? [], (label) => label.textContent).join(' ');

/**
 * The reader starts again, and what has the keyboard (the button a closed dialog has just given it back to) goes with the
 * old page. It goes to the same control of the new one, known by its element, its name and its place among those of that
 * name; while there is none (or it has no name), to the heading of its section, or else of the page. Until the keyboard
 * goes elsewhere, or somebody presses somewhere.
 */
function keepFocusOverRestart(old: Element | null): void {
  if (!(old instanceof HTMLElement) || old === document.body) return;
  const name = nameOf(old);
  const named = () => [...document.getElementsByTagName(old.tagName)].filter((element) => nameOf(element) === name);
  const place = named().indexOf(old);
  const heading = old.closest('section[aria-labelledby]')?.getAttribute('aria-labelledby') ?? '';
  let held = old;
  const observer = new MutationObserver(() => {
    if (old.isConnected) return;
    const next =
      (name ? named()[place] : undefined) ?? document.getElementById(heading) ?? document.getElementById(PAGE_TITLE_ID);
    if (!(next instanceof HTMLElement) || next === document.activeElement) return;
    held = next;
    // The page's heading stands for a panel that is gone: the shorter page may have it out of view.
    next.focus({ preventScroll: next.id !== PAGE_TITLE_ID });
  });
  const taken = (event: Event) => {
    if (event.target !== held) stop();
  };
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    document.removeEventListener('focusin', taken, true);
    document.removeEventListener('pointerdown', stop, true);
  };
  const timer = setTimeout(stop, FOLLOW_MS);
  document.addEventListener('focusin', taken, true);
  document.addEventListener('pointerdown', stop, true);
  observer.observe(document.body, { childList: true, subtree: true });
}

/**
 * The chapter the reader shows. A new version starts the reader again, and an open dialog of its page would be gone with
 * what it says (a refetch on focus or reconnect brings one at any time): it waits until the dialog is closed.
 */
function useVersionAfterDialog(fresh: Chapter | undefined): Chapter | undefined {
  const [shown, setShown] = useState(fresh);
  const waits = Boolean(fresh && shown && fresh.id === shown.id && fresh.version !== shown.version);
  if (!waits && shown !== fresh) setShown(fresh);
  useEffect(() => {
    if (!waits) return undefined;
    let frame = 0;
    const take = () => {
      cancelAnimationFrame(frame);
      if (document.querySelector(OPEN_DIALOG)) return;
      // A frame later: a closed dialog has given the keyboard back by then.
      // (A dialog that opens meanwhile is seen by the observer first, which calls the frame off.)
      frame = requestAnimationFrame(() => {
        observer.disconnect();
        keepFocusOverRestart(document.activeElement);
        setShown(fresh);
      });
    };
    const observer = new MutationObserver(take);
    observer.observe(document.body, { childList: true, subtree: true });
    queueMicrotask(take);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [waits, fresh]);
  return waits ? shown : fresh;
}

/** The reading steps of a chapter (name, content, models → introduction + one step per level-1 heading). */
function useSteps(chapter: Chapter): ReadingStep[] {
  const { t } = useTranslation('chapters');
  const name = chapter.name?.trim() || t('common.unnamed');
  const introTitle = t('reader.progress.intro');
  return useMemo(
    () =>
      readingSteps({
        name,
        introTitle,
        content: chapter.content as Parameters<typeof readingSteps>[0]['content'],
        mainModelId: chapter.mainModelId,
        subchapterModels: chapter.subchapterModels,
        mainAreas: chapter.mainAreas,
      }),
    [name, introTitle, chapter.content, chapter.mainModelId, chapter.subchapterModels, chapter.mainAreas],
  );
}

/** The subchapter whose heading or section the fragment names. */
const stepWithSection = (steps: readonly ReadingStep[], hash: string): string | null =>
  steps.find((step) => [step.id, ...step.sections.map((s) => s.id)].some((id) => id && hash === `#content-${id}`))
    ?.id ?? null;

/**
 * CH-031 (#88): a chapter opened without `?subchapter=` opens on the last subchapter of the reader's progress, if the
 * content still has it. Decided once per visit, *before* the first block is drawn (replace, no flash, no layout
 * shift): the reader shows the loading skeleton until the progress is known (this visit's answer, #234). Later moves to the introduction (no
 * parameter again) are the reader's own and are never undone. A failed progress request just opens the start.
 */
function Resume({
  visitStart,
  onReading,
  decidedId,
  onDecided,
  ...props
}: RemoteAppProps & {
  chapter: Chapter;
  visitStart: number;
  onChanged: () => void;
  onGone: () => void;
  /** The chapter whose opening step is decided: a restart for a new version stays where the reader is. */
  decidedId: string | undefined;
  onDecided: (chapterId: string | undefined) => void;
  /** #443: the reading page is on screen (true) or no longer (false). */
  onReading: (reading: boolean) => void;
}) {
  const { Page, chapter } = props;
  const { t } = useTranslation('chapters');
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const steps = useSteps(chapter);
  const [decided, setDecided] = useState(() => decidedId === chapter.id);
  useEffect(() => {
    if (decided) onDecided(chapter.id);
  }, [decided, onDecided, chapter.id]);
  const anchored = params.has(SUBCHAPTER_PARAM);
  // #825: an address may name a section and no subchapter: the one that has it is opened.
  const named = anchored ? null : stepWithSection(steps, hash);
  // Not refetched here: the Loader's observer asks when the visit starts (a cached answer is stale, so it refetches).
  const progress = useGetChapterReadingProgress(chapter.id ?? '', {
    query: { enabled: !decided && !anchored && !named && Boolean(chapter.id), retry: false, refetchOnMount: false },
  });
  // #234: an answer from before this visit (the cache of the last one, which a later flush may have outdated) is not
  // used: the page waits for the fresh one; a failed request opens the start.
  const outdated = progress.dataUpdatedAt < visitStart;
  const remembered = progress.isError || outdated ? null : resumeStepId(steps, progress.data?.lastSubchapterId);
  const target = named ?? remembered;
  const waiting =
    !decided && !anchored && !named && !progress.isError && (progress.isPending || outdated) && Boolean(chapter.id);
  const resume = !decided && !anchored && !waiting && target !== null;
  // Remembered for the rest of the visit (state adjusted while rendering, as the React docs describe: no extra paint).
  if (!decided && !waiting && !resume) setDecided(true);
  const reading = !waiting && !resume;
  useLayoutEffect(() => {
    if (!reading) return undefined;
    onReading(true);
    return () => onReading(false);
  }, [reading, onReading]);

  if (waiting)
    return (
      <Page title={t('reader.title')}>
        <Skeleton label={t('reader.loading')} rows={6} variant="text" />
      </Page>
    );
  // The page and its skeleton stay mounted while the redirect happens: a bare <Navigate> would render nothing for a frame,
  // the page's header and heading would vanish and come back (layout shift, CLS).
  if (resume)
    return (
      <Page title={t('reader.title')}>
        <Skeleton label={t('reader.loading')} rows={6} variant="text" />
        {/* Only a fragment known here goes on: the router decodes it, and a broken one would end the page. */}
        <Navigate
          replace
          to={{ search: `?${withStep(params, target)}`, hash: named || hash === `#${TEXT_ID}` ? hash : '' }}
        />
      </Page>
    );
  return <Reading {...props} />;
}

function Reading({
  Page,
  Waiting,
  basePath,
  chapter,
  onChanged,
  onGone,
}: RemoteAppProps & { chapter: Chapter; onChanged: () => void; onGone: () => void }) {
  const { t } = useTranslation('chapters');
  const tocId = useId();
  const problemText = useProblemText();
  const viewer = useViewer();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  // Name and description are plain text (DEVCR-M2-5 note): rendered as text, never as markup.
  const name = chapter.name?.trim() || t('common.unnamed');
  const steps = useSteps(chapter);
  // #847: a link in the text may name a section of another subchapter and no `?subchapter=`.
  const named = params.has(SUBCHAPTER_PARAM) ? null : stepWithSection(steps, hash);
  const current = stepIndexOf(steps, params.get(SUBCHAPTER_PARAM) ?? named);
  const step = steps[current]!;
  const articleRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewerHandle>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // #249: "Předchozí / Další" stays at the bottom of the screen once the progress bar is scrolled away.
  const wide = useWideLayout();
  const stepKey = `${step.id ?? 'intro'}:${step.modelId ?? ''}`;
  const floating = useFloatingNav(progressRef, stepKey, wide, navRef);
  const size = useSceneSize(step.id);
  const tocButtonRef = useRef<HTMLDivElement>(null);
  const tocPanelRef = useRef<HTMLDivElement>(null);
  const [tocOpen, setTocOpen] = useState(false);
  useLearning(chapter.id ?? '', step.id); // T2 reading time of the subchapter on screen (AN-7, analytics.client)

  const navigate = useNavigate();
  /** CH-035: a link to a chapter, model or quiz of this application opens through the router, without a page load. */
  const openInternalLink = useCallback((href: string) => void navigate(href), [navigate]);
  // Written into the address, which the next fragment link (the skip link) keeps.
  useEffect(() => {
    if (named) void navigate({ search: `?${withStep(params, named)}`, hash }, { replace: true });
  }, [named, params, hash, navigate]);
  /**
   * Shows step `index`: the subchapter goes into the URL (`?subchapter=`, reload keeps it). With a `target` (the
   * step's heading, `stepTarget`) the URL also names the element to move to, and the shell's focus after navigation
   * takes the keyboard and screen reader there, as for any link to a fragment; the shell scrolls only when it is off
   * screen (#249).
   */
  const goTo = useCallback(
    (index: number, options: { replace?: boolean; target?: string } = {}) => {
      const step = steps[index];
      if (!step) return;
      const next = new URLSearchParams(params);
      if (step.id) next.set(SUBCHAPTER_PARAM, step.id);
      else next.delete(SUBCHAPTER_PARAM);
      const hash = options.target ?? '';
      void navigate(
        { search: `?${next.toString()}`, hash: hash ? `#${hash}` : '' },
        { replace: options.replace ?? false },
      );
    },
    [steps, params, navigate],
  );
  const reveal = useCallback((index: number) => goTo(index, { replace: true }), [goTo]);
  // A page opened or reloaded on a section's address: Chromium looks for it before the text is there.
  useEffect(() => {
    // As it is: the ids are plain, and a broken address must not end the page.
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, []);

  // Models of the chapter in one request (R25, MOD-014): a model the reader may not see (a draft for a student,
  // deleted) is left out of the answer and the viewer shows "Model teď není dostupný" for it.
  const modelIds = chapter.modelIds ?? [];
  const models = useListModelsByIds({ ids: [...modelIds] }, { query: { enabled: modelIds.length > 0 } });
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const modelHeadingRef = useRef<HTMLHeadingElement>(null);
  const modelRetryFocus = useRetryFocus(models.data !== undefined, models.isError && !models.data, modelHeadingRef);
  const modelName = models.data?.find((m) => m.id === step.modelId)?.name ?? undefined;
  // Areas of the model on screen, reported by the viewer's chunk (it parses the models' area CSV).
  const [shown, setShown] = useState<{ modelId: string; areas: readonly ViewerArea[] }>(NO_AREAS);
  const onAreas = useCallback((modelId: string, areas: readonly ViewerArea[]) => setShown({ modelId, areas }), []);
  const areas = useMemo(() => (shown.modelId === step.modelId ? shown.areas : []), [shown, step.modelId]);
  const onViewerSelect = useStepArea({ step, models: models.data, shown, viewerRef });
  // The scene on its way may still move the text: the end waits for the viewer, or for the notice instead of it.
  const sceneSettled =
    !step.modelId || shown !== NO_AREAS || (!models.isPending && !models.data?.some((m) => m.id === step.modelId));
  // CH-030: read = the end of the subchapter was scrolled to; the last subchapter and the reads are saved (R56).
  const reading = useReadingProgress({
    chapterId: chapter.id ?? '',
    steps,
    current,
    articleRef,
    settled: sceneSettled,
    onGone,
  });
  const marks = useAreaMarks(models.data, step.modelId, areas, onViewerSelect);
  // The text re-renders with the step and the areas (area links): the search takes its ranges from it again.
  const found = useChapterSearch(articleRef, current, reveal, areas);
  const search = found.query;

  // CH-037: the link names the area by id; its colour comes from the served model's areas.
  const areaColor = useCallback(
    (area: AreaRef) => shownAreaColor(models.data, { modelId: step.modelId, areas }, area),
    [areas, models.data, step.modelId],
  );
  const onAreaSelect = useCallback(
    (area: AreaRef, term?: Element) => {
      const color = areaColorOf(models.data, area);
      if (color === null) return;
      // A collapsed model opens to show what was chosen.
      size.setCollapsed(false, term);
      viewerRef.current?.highlightArea(area.modelId, area.textureId, color);
    },
    [models.data, size],
  );

  const number = subchapterNumber(steps, current);
  const subchapters = subchapterCount(steps);

  const query = searchQuery(search);
  const total = found.occurrences.length;
  const matchedSteps = found.perStep.size;
  const listed = steps
    .map((s, index) => ({ s, index }))
    .filter(({ s, index }) => !query || found.perStep.has(index) || searchQuery(s.title).includes(query));

  const closeToc = () => {
    setTocOpen(false);
    tocButtonRef.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  // The panel lies over the page: it closes as soon as the keyboard is anywhere else, so what has the focus is never
  // under it, and Escape closes it wherever the focus is.
  useEffect(() => {
    const panel = tocPanelRef.current;
    if (!tocOpen || !panel) return undefined;
    panel.focus({ preventScroll: true });
    // WebKit focuses the target of the URL's fragment again when a lazy chunk has loaded (the search field's, at the
    // first opening). The keyboard cannot get there by itself (not a tab stop, under the panel): it goes back.
    const leave = (event: FocusEvent) => {
      const { target } = event;
      if (!(target instanceof Element) || panel.contains(target)) return;
      if (target.id && window.location.hash === `#${target.id}`) panel.focus({ preventScroll: true });
      else setTocOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setTocOpen(false);
      tocButtonRef.current?.querySelector('button')?.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', leave);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('focusin', leave);
      document.removeEventListener('keydown', escape);
    };
  }, [tocOpen]);
  // Moving to an occurrence closes the panel, which lies over the text; the bar below the text goes on from there.
  const toSearchBarRef = useRef(false);
  const goToOccurrence = (move: () => void) => {
    move();
    toSearchBarRef.current = true;
    setTocOpen(false);
  };
  const searching = !tocOpen && found.active !== null && total > 0;
  useEffect(() => {
    if (!toSearchBarRef.current || !searching) return;
    toSearchBarRef.current = false;
    navRef.current?.querySelector<HTMLButtonElement>('[data-search-next] button')?.focus({ preventScroll: true });
  }, [searching]);
  const foundIn = found.active === null ? null : subchapterNumber(steps, found.occurrences[found.active]?.step ?? 0);
  const searchAt =
    found.active === null
      ? ''
      : foundIn === null
        ? t('reader.search.atIntro', { index: found.active + 1, count: total })
        : t('reader.search.at', { index: found.active + 1, count: total, step: foundIn });
  const endSearch = () => {
    found.setQuery('');
    articleRef.current?.focus({ preventScroll: true });
  };

  const stepLabel = (s: ReadingStep, index: number) => {
    if (s.id === null) return s.title;
    const values = { number: subchapterNumber(steps, index)!, title: s.title };
    return reading.read.has(s.id) ? t('reader.progress.stepRead', values) : t('reader.progress.step', values);
  };

  const nextPrev = (
    <nav
      ref={navRef}
      className={styles.nextPrev}
      data-floating={floating || searching ? '' : undefined}
      data-searching={searching ? '' : undefined}
      aria-label={t('reader.nav.label')}
    >
      {/* Always there, so that what it says is heard. */}
      <p role="status" className={styles.searchAt}>
        {searching ? searchAt : ''}
      </p>
      {searching ? (
        <div className={styles.searchButtons}>
          <Button variant="quiet" onPress={found.previous}>
            {t('reader.search.previous')}
          </Button>
          <span data-search-next="">
            <Button variant="quiet" onPress={found.next}>
              {t('reader.search.next')}
            </Button>
          </span>
          <Button variant="quiet" onPress={endSearch}>
            {t('reader.search.end')}
          </Button>
        </div>
      ) : (
        <>
          {current > 0 ? (
            <Link
              className={styles.prev}
              data-nav="prev"
              to={`${hrefs.detail(basePath, chapter.id ?? '', steps[current - 1]!.id)}#${stepTarget(steps[current - 1]!)}`}
            >
              <small>
                <span className={styles.navLong}>{t('reader.nav.previous')}</span>
                <span className={styles.navShort} aria-hidden="true">
                  {t('reader.nav.previousShort')}
                </span>
              </small>
              <b>{steps[current - 1]!.title}</b>
            </Link>
          ) : (
            <span />
          )}
          {current < steps.length - 1 ? (
            <Link
              className={styles.next}
              data-nav="next"
              to={`${hrefs.detail(basePath, chapter.id ?? '', steps[current + 1]!.id)}#${stepTarget(steps[current + 1]!)}`}
            >
              <small>
                <span className={styles.navLong}>{t('reader.nav.next')}</span>
                <span className={styles.navShort} aria-hidden="true">
                  {t('reader.nav.nextShort')}
                </span>
              </small>
              <b>{steps[current + 1]!.title}</b>
            </Link>
          ) : null}
        </>
      )}
    </nav>
  );

  const unavailable = !models.isPending && !!models.data && !models.data.some((m) => m.id === step.modelId);
  const scene = step.modelId ? (
    models.isPending ? (
      // The viewer's box from the start, so the page does not jump when the scene comes (CLS, nfr.md).
      <div className={slot.slot}>
        <p role="status">{t('reader.model.loading')}</p>
      </div>
    ) : models.isError && !models.data ? (
      // The batch failed (outage, network): not "not available" (that says the model is gone), but an error
      // the reader can retry; the text stays readable (DEVCR-M2-8 MINOR 2).
      <div className={slot.notice}>
        <Notification
          tone="danger"
          title={t('reader.model.error')}
          action={
            <Button
              variant="secondary"
              id={modelRetryFocus.retryId}
              onPress={(event) => modelRetryFocus.arm(event.target, models.refetch())}
            >
              {t('common.retry')}
            </Button>
          }
        >
          {problemText(models.error)}
        </Notification>
      </div>
    ) : !models.data?.some((m) => m.id === step.modelId) ? (
      // Left out of the batch answer: a draft for a student or deleted (#50, board KStavy). Said here, in
      // every browser (also without WebGL), and the viewer's code is not downloaded for nothing.
      <div className={slot.notice}>
        <Notification tone="info" title={t('reader.model.unavailable.title')}>
          {t('reader.model.unavailable.text')}
        </Notification>
      </div>
    ) : (
      <Scene
        {...(Waiting ? { Waiting } : {})}
        models={models.data ?? []}
        activeModelId={step.modelId}
        viewerRef={viewerRef}
        onAreas={onAreas}
        onAreaSelect={marks.onViewerSelect}
        areaCallouts
      />
    )
  ) : null;

  const actions =
    (viewer.canEdit(chapter) && chapter.id) || viewer.isAdmin ? (
      <div className={styles.actions}>
        {viewer.canEdit(chapter) && chapter.id ? (
          <Link className={linkButtonClass('secondary')} to={hrefs.edit(basePath, chapter.id)}>
            {t('reader.edit')}
          </Link>
        ) : null}
        {viewer.isAdmin ? <ChangeOwner chapter={chapter} isAdmin={viewer.isAdmin} onChanged={onChanged} /> : null}
      </div>
    ) : null;

  const text = (heading: ReactNode, inline: ReactNode) => (
    <>
      {/* The editor for whoever may change the chapter (owner teacher, admin; D1; a co-author, ADR 0010 R106) and,
          for an admin, the owner change (M2-13). The API decides anyway. */}
      <div className={styles.heading}>
        {heading}
        {actions}
      </div>
      {chapter.description ? <p className={styles.description}>{chapter.description}</p> : null}
      {viewer.canManage(chapter) && chapter.id && chapter.state === 'published' ? (
        <NoReaderNote chapterId={chapter.id} />
      ) : null}

      <div ref={progressRef} className={styles.progressBar}>
        {steps.length > 1 ? (
          <nav
            className={styles.progress}
            aria-label={
              number === null
                ? t('reader.progress.labelIntro')
                : t('reader.progress.label', { current: number, total: subchapters })
            }
          >
            <ol className={styles.segments}>
              {steps.map((s, index) => (
                <li key={s.id ?? 'intro'}>
                  <button
                    type="button"
                    className={styles.segment}
                    aria-current={index === current ? 'step' : undefined}
                    data-read={s.id !== null && reading.read.has(s.id) ? '' : undefined}
                    aria-label={stepLabel(s, index)}
                    title={stepLabel(s, index)}
                    // #249: the page stays where it is (the heading under the bar is on screen); focus goes to it.
                    onClick={() => goTo(index, { target: stepTarget(s) })}
                  />
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div ref={tocButtonRef}>
          <Button
            variant="secondary"
            className={styles.tocToggle}
            aria-expanded={tocOpen}
            aria-controls={tocId}
            onPress={() => setTocOpen((open) => !open)}
          >
            {t('reader.toc.open')}
          </Button>
        </div>
        <p className={styles.position}>
          <span className={styles.current}>{step.title}</span>
          {number === null ? null : (
            <span>{t('reader.progress.position', { current: number, total: subchapters })}</span>
          )}
          {reading.total > 0 ? (
            <span>{t('reader.progress.count', { read: reading.readCount, total: reading.total })}</span>
          ) : null}
        </p>

        {/* A panel over the text column (the whole screen on a phone); it closes when the keyboard leaves it. */}
        <div
          id={tocId}
          ref={tocPanelRef}
          className={styles.toc}
          hidden={!tocOpen}
          role="region"
          aria-labelledby={`${tocId}-title`}
          tabIndex={-1}
        >
          <div className={styles.tocMain}>
            <div className={styles.tocHead}>
              <h2 id={`${tocId}-title`} className={styles.modelTitle}>
                {t('reader.toc.list')}
              </h2>
              <Button variant="quiet" onPress={() => closeToc()}>
                {t('reader.toc.close')}
              </Button>
            </div>
            <div
              onKeyDown={(event) => {
                // Only the search field's Enter: what stands for a field that did not load has buttons of its own.
                if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
                  event.preventDefault();
                  if (total > 0) goToOccurrence(event.shiftKey ? found.previous : found.next);
                }
              }}
            >
              {/* Loaded on the first opening of the panel: the closed panel costs the reader nothing (budget). */}
              {tocOpen ? (
                <LazySection name={t('reader.search.label')} fallback={<div className={styles.fieldSlot} />}>
                  <TextField
                    type="search"
                    label={t('reader.search.label')}
                    placeholder={t('reader.search.placeholder')}
                    value={search}
                    onChange={found.setQuery}
                  />
                </LazySection>
              ) : null}
            </div>
            <div className={styles.searchStatus}>
              <p role="status">
                {!tocOpen || !query
                  ? ''
                  : total === 0
                    ? t('reader.search.none', { query: search.trim() })
                    : found.active === null
                      ? t('reader.search.count', { query: search.trim(), count: total, steps: matchedSteps })
                      : searchAt}
              </p>
              {total > 0 ? (
                <div className={styles.searchButtons}>
                  <Button variant="quiet" onPress={() => goToOccurrence(found.previous)}>
                    {t('reader.search.previous')}
                  </Button>
                  <Button variant="quiet" onPress={() => goToOccurrence(found.next)}>
                    {t('reader.search.next')}
                  </Button>
                </div>
              ) : null}
            </div>
            <ol className={styles.tocList} aria-label={t('reader.toc.list')}>
              {listed.map(({ s, index }) => {
                const hits = found.perStep.get(index) ?? 0;
                return (
                  <li key={s.id ?? 'intro'}>
                    <button
                      type="button"
                      className={styles.tocItem}
                      aria-current={index === current ? 'step' : undefined}
                      onClick={() => {
                        setTocOpen(false);
                        goTo(index, { target: stepTarget(s) });
                      }}
                    >
                      <span className={styles.tocNumber}>{subchapterNumber(steps, index)}</span>
                      <span className={styles.tocTitle}>{s.title}</span>
                      {hits > 0 ? <span className={styles.hits}>{t('reader.toc.hits', { count: hits })}</span> : null}
                    </button>
                    {s.sections.length > 0 ? (
                      <ul className={styles.sections}>
                        {s.sections.map((section) => (
                          <li key={section.id}>
                            <a
                              className={styles.section}
                              href={`#content-${section.id}`}
                              onClick={(event) => {
                                event.preventDefault();
                                setTocOpen(false);
                                goTo(index, { target: `content-${section.id}` });
                              }}
                            >
                              {section.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            {query && listed.length === 0 ? <p className={styles.muted}>{t('reader.toc.noMatch')}</p> : null}
          </div>
        </div>
      </div>

      {inline}

      {/* Every step is rendered (search counts in all of them), only the current one is shown. */}
      <div
        id={TEXT_ID}
        ref={articleRef}
        className={styles.article}
        tabIndex={-1}
        aria-label={t('reader.text', { title: step.title })}
        role="region"
      >
        {steps.map((s, index) => (
          <Fragment key={s.id ?? 'intro'}>
            <section hidden={index !== current} {...{ [STEP_CONTENT_ATTR]: index }}>
              <ContentView
                content={{ blocks: s.blocks }}
                renderImage={renderChapterImage}
                onNavigate={openInternalLink}
                areaColor={areaColor}
                onAreaSelect={onAreaSelect}
                areaSelected={marks.selected}
              />
            </section>
            {/* The end of the subchapter: seen = read (CH-030). Next to the step's section, not in it, so the
                student preview (same section DOM as the reader) and the search never meet it. */}
            <div
              aria-hidden="true"
              hidden={index !== current}
              className={styles.stepEnd}
              {...{ [STEP_END_ATTR]: index }}
            />
          </Fragment>
        ))}
      </div>

      {nextPrev}
    </>
  );

  return (
    <Page
      title={name}
      sceneContent={(heading) => (
        <>
          <ReaderColumns
            text={(inline) => text(heading, inline)}
            scene={scene}
            notice={unavailable || (models.isError && !models.data)}
            title={modelName ? t('reader.model.title', { name: modelName }) : t('reader.model.untitled')}
            titleId={`${tocId}-model`}
            titleRef={modelHeadingRef}
            size={size}
          />
          {/* The page has no floating "Nahoru" (the scene reaches the window's edge): the footer's link stays. */}
          <div className={styles.after} data-footer-top="" data-page-column="">
            {chapter.id && current === steps.length - 1 ? <NextInCourse chapterId={chapter.id} /> : null}
            {chapter.id && chapter.state === 'published' ? (
              <LazySection name={t('reader.quizzes.title')}>
                <QuizSection chapterId={chapter.id} />
              </LazySection>
            ) : null}
            {viewer.canManage(chapter) && chapter.id ? (
              // A section each: one that does not load leaves the other two.
              <>
                <LazySection name={t('reader.parts.access')}>
                  <AccessPanel chapter={chapter} />
                </LazySection>
                <LazySection name={t('reader.parts.collaborators')}>
                  <CollaboratorsPanel chapterId={chapter.id} ownerId={chapter.ownerId ?? null} />
                </LazySection>
                <LazySection name={t('reader.parts.reach')}>
                  <ReachPanel chapterId={chapter.id} />
                </LazySection>
              </>
            ) : chapter.myRight === 'share' || chapter.myRight === 'edit' ? (
              // ADR 0010 R103: a `share` collaborator sees only that the chapter is shared with her, never the list
              // (T-B9-12); a co-author (`edit`) sees the list read-only (O6), but no access or reach (O2, O4).
              <>
                <p className={styles.back}>
                  {chapter.creatorName && chapter.creatorId === chapter.ownerId
                    ? t('reader.sharedBy', { name: chapter.creatorName })
                    : t('reader.shared')}
                </p>
                {chapter.myRight === 'edit' && chapter.id && viewer.isTeacher ? (
                  <LazySection name={t('reader.parts.collaborators')}>
                    <CollaboratorsPanel chapterId={chapter.id} ownerId={chapter.ownerId ?? null} readOnly />
                  </LazySection>
                ) : null}
              </>
            ) : null}
            <p className={styles.back}>
              <Link to={hrefs.list(basePath)}>{t('reader.backToList')}</Link>
            </p>
          </div>
        </>
      )}
    />
  );
}
