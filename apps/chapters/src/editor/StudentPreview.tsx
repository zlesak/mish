import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef, ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { areaColorOf, shownAreaColor } from '../reader/areaColor';
import { ReaderColumns, useSceneSize } from '../reader/ReaderColumns';
import { ReaderText, TEXT_ID } from '../reader/ReaderText';
import { Scene } from '../reader/Scene';
import { useAreaMarks } from '../reader/useAreaMarks';
import { readingSteps, stepIndexOf, stepWithSection } from '../reader/steps';
import { useStepArea } from '../reader/useStepArea';
import { hrefs, SUBCHAPTER_PARAM } from '../routes';
import readerStyles from '../reader/Reader.module.css';
import slot from '../SceneSlot.module.css';
import { mainAreasToSave, type MainAreas } from './findings';
import styles from './Editor.module.css';

export interface StudentPreviewProps {
  name: string;
  description: string;
  /** The sanitized document (`parseContent`), as the server would store it. */
  content: ChapterContent;
  mainModelId: string | null;
  subchapterModels: Readonly<Record<string, string>>;
  mainAreas?: MainAreas;
  models: readonly Model[];
  /** The models are still on their way: none of them is "not available" yet. */
  modelsLoading?: boolean;
  /** The stored chapter, for the links of its text to its own subchapters. */
  chapterId?: string | undefined;
  basePath?: string;
  /** Something is not saved yet: the strip says so. */
  dirty?: boolean;
  /** "Zpět k úpravám" and Escape. */
  onClose: () => void;
}

const NO_AREAS = { modelId: '', areas: [] as readonly ViewerArea[] };

/** What keeps Escape to itself while it is there: a dialog, the viewer's full screen. */
const KEEPS_ESCAPE = '[data-mish-dialog], [data-fullscreen]';
/** Marks the part of the page the preview stands for: what is left in it (a lazy menu's mark) keeps no key. */
const BEHIND = 'data-behind-preview';

/**
 * Takes the window for the preview: a box in <body> instead of the part of the page that holds the anchor, which is
 * neither drawn, read by a screen reader nor reached by the keyboard until the preview closes. The window's own scroll
 * stays the reader's; dialogs and popovers, also of the shell, lie in <body> beside it and work. Returns the anchor's
 * ref and, once it is there, the box.
 */
function useWholeWindow(): [(anchor: HTMLElement) => () => void, HTMLElement | null] {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const take = useCallback((anchor: HTMLElement) => {
    const behind = anchor.closest<HTMLElement>('body > *')!;
    const display = behind.style.display;
    const host = document.createElement('div');
    behind.style.display = 'none';
    behind.setAttribute(BEHIND, '');
    document.body.append(host);
    window.scrollTo(0, 0);
    setBox(host);
    return () => {
      behind.style.display = display;
      behind.removeAttribute(BEHIND);
      host.remove();
    };
  }, []);
  return [take, box];
}

/**
 * "Náhled pro studenty" (#25, #994): the unsaved chapter as a student will read it, over the whole window, through the
 * reader's own pieces (reading steps from the outline, the text column with its contents and search, the columns and
 * the scene), so the teacher sees the DOM a student will get (a test compares the step texts of both). Nothing is
 * counted as read and nothing is saved; what stands below a chapter (quizzes, the course's next chapter) is left out.
 * The URL stays the editor's.
 */
export function StudentPreview(props: StudentPreviewProps) {
  const [anchorRef, box] = useWholeWindow();
  return (
    <>
      <span ref={anchorRef} hidden />
      {box ? createPortal(<Preview {...props} box={box} />, box) : null}
    </>
  );
}

function Preview({
  name,
  description,
  content,
  mainModelId,
  subchapterModels,
  mainAreas,
  models,
  modelsLoading = false,
  chapterId,
  basePath = '',
  dirty = false,
  onClose,
  box,
}: StudentPreviewProps & { box: HTMLElement }) {
  const { t } = useTranslation('chapters');
  const modelHeadingId = useId();
  const stripId = useId();
  const navigate = useNavigate();
  // #234: an internal link goes through the router, as in the reader (a plain <a> would reload the whole page).
  const openInternalLink = useCallback((href: string) => void navigate(href), [navigate]);
  const steps = useMemo(
    () =>
      readingSteps({
        name: name.trim() || t('common.unnamed'),
        introTitle: t('reader.progress.intro'),
        content,
        mainModelId: mainModelId ?? undefined,
        subchapterModels: Object.entries(subchapterModels).map(([headingBlockId, modelId]) => ({
          headingBlockId,
          modelId,
        })),
        mainAreas: mainAreasToSave(content, mainAreas ?? {}),
      }),
    [name, content, mainModelId, subchapterModels, mainAreas, t],
  );
  // The subchapter shown and, after a move, the element the keyboard goes to.
  const [at, setAt] = useState<{ index: number; target?: string }>({ index: 0 });
  const current = Math.min(at.index, steps.length - 1);
  const step = steps[current]!;
  const goTo = useCallback((index: number, options: { target?: string } = {}) => setAt({ index, ...options }), []);
  const reveal = useCallback((index: number) => setAt({ index }), []);
  useEffect(() => {
    if (!at.target) return;
    const target = box.querySelector<HTMLElement>(`[id="${CSS.escape(at.target)}"]`);
    if (!target) return;
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    const { top, bottom } = target.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) target.scrollIntoView?.({ block: 'start' });
  }, [at, box]);

  const articleRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewerHandle>(null);
  const [shown, setShown] = useState(NO_AREAS);
  const onAreas = useCallback((modelId: string, areas: readonly ViewerArea[]) => setShown({ modelId, areas }), []);
  const areas = shown.modelId === step.modelId ? shown.areas : NO_AREAS.areas;
  // CH-037: the link names the area by id; its colour comes from the served model's areas.
  const areaColor = useCallback(
    (area: AreaRef) => shownAreaColor(models, { modelId: step.modelId, areas }, area),
    [areas, models, step.modelId],
  );
  const size = useSceneSize(step.id);
  const onAreaSelect = useCallback(
    (area: AreaRef, term?: Element) => {
      const color = areaColorOf(models, area);
      if (color === null) return;
      size.setCollapsed(false, term);
      viewerRef.current?.highlightArea(area.modelId, area.textureId, color);
    },
    [models, size],
  );
  const onViewerSelect = useStepArea({ step, models, shown, viewerRef });
  const marks = useAreaMarks(models, step.modelId, areas, onViewerSelect);
  const model = models.find((m) => m.id === step.modelId);
  const available = model !== undefined;
  const modelName = model?.name ?? undefined;

  const closeRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLElement>(null);
  useEffect(() => closeRef.current?.querySelector('button')?.focus({ preventScroll: true }), []);
  // The strip stays at the top where it has the room (Editor.module.css): the reader's pieces stick below it.
  useLayoutEffect(() => {
    const strip = stripRef.current!;
    const measure = () => {
      const stuck = getComputedStyle(strip).position === 'sticky';
      box.style.setProperty('--mish-header-offset', `${stuck ? strip.offsetHeight : 0}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(strip);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [box]);

  // Escape leaves, unless something inside took that press for itself (asked once every listener has run).
  const closeNowRef = useRef(onClose);
  useEffect(() => {
    closeNowRef.current = onClose;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing) return;
      if ([...document.querySelectorAll(KEEPS_ESCAPE)].some((keeper) => !keeper.closest(`[${BEHIND}]`))) return;
      timer = setTimeout(() => {
        if (!event.defaultPrevented) closeNowRef.current();
      });
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      clearTimeout(timer);
    };
  }, []);

  // A link of the text to its own chapter moves within the preview, as it does for a student; it leaves nothing. On the
  // window, before the editor's question about leaving.
  useEffect(() => {
    if (!chapterId) return undefined;
    const own = hrefs.detail(basePath, chapterId);
    const move = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || !box.contains(link)) return;
      const url = new URL(link.getAttribute('href')!, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== own) return;
      event.preventDefault();
      event.stopPropagation();
      const named = url.searchParams.get(SUBCHAPTER_PARAM) ?? stepWithSection(steps, url.hash);
      const index = stepIndexOf(steps, named);
      goTo(index, { target: url.hash.slice(1) || (steps[index]!.id ? `content-${steps[index]!.id}` : TEXT_ID) });
    };
    window.addEventListener('click', move, true);
    return () => window.removeEventListener('click', move, true);
  }, [basePath, chapterId, box, steps, goTo]);

  const text = (inline: ReactNode) => (
    <>
      <div className={readerStyles.heading}>
        {/* The page's own h1 is hidden with the page: this one is the only heading of that level on screen. */}
        <div role="heading" aria-level={1} className={styles.previewTitle}>
          {name.trim() || t('common.unnamed')}
        </div>
      </div>
      {description.trim() ? <p className={readerStyles.description}>{description.trim()}</p> : null}
      <ReaderText
        steps={steps}
        current={current}
        goTo={goTo}
        reveal={reveal}
        areas={areas}
        articleRef={articleRef}
        inline={inline}
        content={{ onNavigate: openInternalLink, areaColor, onAreaSelect, areaSelected: marks.selected }}
      />
    </>
  );
  const scene = !step.modelId ? null : available ? (
    <Scene
      models={models}
      activeModelId={step.modelId}
      viewerRef={viewerRef}
      onAreas={onAreas}
      onAreaSelect={marks.onViewerSelect}
      areaCallouts
    />
  ) : modelsLoading ? (
    <div className={slot.slot}>
      <p role="status">{t('reader.model.loading')}</p>
    </div>
  ) : (
    <div className={slot.notice}>
      <Notification tone="info" title={t('reader.model.unavailable.title')}>
        {t('reader.model.unavailable.text')}
      </Notification>
    </div>
  );

  return (
    <div className={styles.preview} data-preview="students">
      <section ref={stripRef} className={styles.strip} aria-labelledby={stripId}>
        <p className={styles.stripText}>
          <strong id={stripId}>{t('editor.actions.preview')}</strong>
          {dirty ? <span> · {t('editor.preview.unsaved')}</span> : null}
        </p>
        <div ref={closeRef}>
          <Button variant="secondary" onPress={onClose}>
            {t('editor.actions.backToEdit')}
          </Button>
        </div>
      </section>
      <main>
        <ReaderColumns
          text={text}
          scene={scene}
          notice={!available && !modelsLoading}
          title={modelName ? t('reader.model.title', { name: modelName }) : t('reader.model.untitled')}
          titleId={modelHeadingId}
          size={size}
        />
      </main>
    </div>
  );
}
