import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { type LostSave, type OpenCreate } from '@mish/api-client';
import { useListChapterAccessGrants, type Chapter, type ChapterInput } from '@mish/api-client/chapters';
import { buildOutline, type AreaRef, type ChapterContent } from '@mish/content';
import { useFlag } from '@mish/flags/web';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { LocalDraftOffer } from '@mish/ui/local-draft';
import { Notification, LazySection, lazyRetry } from '@mish/ui/notification';
import { useNarrowOutline } from '@mish/ui/outline-panel';
import { HISTORY_STEP_EVENT } from '@mish/ui/page';
import { SidePanelEdge } from '@mish/remote-kit/side-panel';
import { Skeleton } from '@mish/ui/skeleton';
import { TextField } from '@mish/ui/text-field';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import type { AreaLinkTarget, ContentEditorHandle } from './adapter';
import { AreaLinkDialog } from './AreaLinkDialog';
import { ContentEditor } from './content';
import { useChapterImages } from '../common/useChapterImages';
import { findingText } from './findingText';
import { activeAreas, areaAt, checkEditor, type EditorFinding } from './findings';
import { ModelPicker, type PickerTarget } from '../common/ModelPicker';
import { ModelsPanel, modelRowId } from './ModelsPanel';
import { distinctTargets, hasUnjudgedTargets, useTargetStates } from '../common/useLinkTargets';
import { linkReaders, useRestrictedTargets } from '../access/link-reach';
import { useChapterModels } from './useChapterModels';
import { ConflictDialog } from './ConflictDialog';
import { DeleteChapterDialog } from './DeleteChapterDialog';
import { EditorActionBar } from './EditorActionBar';
import { EditorLeaveDialog } from './EditorLeaveDialog';
import { ImportChapterDialog } from './ImportChapterDialog';
import { PublishDialog } from './PublishDialog';
import { DEFAULT_CHOICE, type ChapterReaders, type ChoiceProblem, type PublishChoice } from '../access/publish-choice';
import type { LostRestore } from './VersionRestore';
import { DeleteFailure, SaveNotices } from './SaveNotices';
import { useChapterSave } from './useChapterSave';
import { PreviewBoundary } from './PreviewBoundary';
import { useOpenerReturn, useVersionsEntry, VersionsSlot } from './versionsEntry';
import { usePreviewEntry, markOf } from './usePreviewEntry';
import { useReplacedChapter } from './useReplacedChapter';
import { droppedAreas, undoPlan, type ChapterDraftBody } from './chapterDraft';
import { useChapterDraft } from './useChapterDraft';
import { readByPart, storeByPart } from './viewPreference';
import { QuietSampleNote } from '../reader/QuietSampleNote';
import styles from './Editor.module.css';

// The student preview (content renderer, reading steps, the scene) is downloaded when the teacher first asks for it, not
// with the editor (#234: @mish/content/react is shared JavaScript on the route's first load).
const StudentPreview = lazyRetry(() =>
  import('./StudentPreview').then((module) => ({ default: module.StudentPreview })),
);
// "Zrušit publikování" loads when it is asked for: a new chapter never needs it.
const UnpublishChapterDialog = lazyRetry(() => import('./UnpublishChapterDialog'));
const MODELS_ANCHOR = 'modely-podkapitol';

/** The save bar's "Další akce"; its `aria-haspopup` is "menu" until the menu's code is there and "true" after. */
const focusBarMenu = () => document.querySelector<HTMLElement>('[data-mish-save-bar] [aria-haspopup]')?.focus();

/** The scroll and the focus of the page now. */
const placeNow = (opener?: string) => ({
  x: window.scrollX,
  y: window.scrollY,
  focus: document.activeElement,
  opener,
});

type Open = null | 'publish' | 'unpublish' | 'conflict' | 'delete' | 'import';

export interface ChapterEditorProps extends RemoteAppProps {
  /** The chapter to edit; absent on /chapters/new. */
  chapter?: Chapter;
  /** The readers chosen for an earlier publish of this chapter that did not end well. */
  choice?: PublishChoice | null;
  /**
   * Reads the chapter again (after "Kapitola se mezitím změnila"); the page then starts from the new version. Resolves
   * whether the read succeeded: after a failure the editor stays as it is and says so.
   */
  reload: () => Promise<boolean>;
  /** Started from the version that `reload` read: the notice says so and takes the focus. */
  reloaded?: boolean;
  /**
   * Held by the page: the `data-opens` of the button whose dialog made a new version. The editor started from that
   * version gives it the keyboard.
   */
  openerRef?: RefObject<string | undefined>;
  /** A new chapter was saved and the editor stays: the page then keeps it under the chapter's edit address. */
  onCreated: (id: string) => void;
}

/**
 * The chapter editor (#25, #48, #49, #50, boards KEditor and KStavy): name and description, the content in the
 * rich-text editor (adapter.ts), Kontrola from the server's own check, the subchapter models, "Náhled pro studenty",
 * and saving as a draft or publishing with the warnings asked about first. Conflicts (CH-023), leaving with unsaved
 * changes and deleting each have their dialog.
 */
export function ChapterEditor(props: ChapterEditorProps) {
  // "Obnovit" starts the form again from the stored draft (the rich-text editor reads its document only at start).
  const [restored, setRestored] = useState<{ body: ChapterDraftBody; n: number } | null>(null);
  // What the server holds after a save that left the editor open (with later changes unsaved).
  const [saved, setSaved] = useState<Chapter>();
  // All outlive "Obnovit": the version saved for a publish whose result is unknown, a save and a create without an
  // answer.
  const createRef = useRef<OpenCreate<ChapterInput>>(undefined);
  const unknownRef = useRef<number>(undefined);
  const lostRef = useRef<LostSave<Chapter>>(undefined);
  const restoreRef = useRef<LostRestore>(undefined);
  const chapter = saved ?? props.chapter;
  // CH-060: how the author edits, remembered in this browser; outlives "Obnovit" also where nothing can be stored.
  const [byPart, setByPart] = useState(readByPart);
  return (
    <ChapterEditorForm
      key={restored?.n ?? 0}
      {...props}
      byPart={byPart}
      onByPartChange={(next) => {
        storeByPart(next);
        setByPart(next);
      }}
      {...(chapter ? { chapter } : null)}
      reloaded={props.reloaded === true && !restored}
      stayed={saved !== undefined}
      onStay={setSaved}
      unknownRef={unknownRef}
      lostRef={lostRef}
      restoreRef={restoreRef}
      createRef={createRef}
      restored={restored?.body}
      onRestore={(body) => setRestored({ body, n: (restored?.n ?? 0) + 1 })}
    />
  );
}

interface FormProps extends ChapterEditorProps {
  byPart: boolean;
  onByPartChange: (byPart: boolean) => void;
  restored: ChapterDraftBody | undefined;
  onRestore: (body: ChapterDraftBody) => void;
  stayed: boolean;
  onStay: (saved: Chapter) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<Chapter> | undefined>;
  restoreRef: RefObject<LostRestore | undefined>;
  createRef: RefObject<OpenCreate<ChapterInput> | undefined>;
}

function ChapterEditorForm(props: FormProps) {
  const { Page, basePath, events, chapter, reload, reloaded, restored, onRestore, openerRef } = props;
  const { stayed, onStay, onCreated, unknownRef, lostRef, restoreRef, createRef } = props;
  const { byPart, onByPartChange } = props;
  // The part the editor shows; `null` until it says one.
  const [part, setPart] = useState<string | null>(null);
  const [sideSlot, setSideSlot] = useState<HTMLDivElement | null>(null);
  const narrow = useNarrowOutline();
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const moodleImport = useFlag('chapters.moodle-import');
  const baseId = useId();
  const editing = chapter !== undefined;
  // ADR 0010 O1 (#394): a co-author saves the content (and a published chapter stays published), but never publishes or
  // deletes it; those buttons exist only for whoever manages the chapter. The API decides anyway.
  const manages = !editing || viewer.canManage(chapter);
  const published = chapter?.state === 'published';

  // Refused findings are of the document as it was sent.
  const [refused, setRefused] = useState<EditorFinding[]>([]);
  const forgetRefused = useCallback(() => setRefused([]), []);
  const form = useChapterDraft({ chapter, restored, onRevised: forgetRefused });
  const { initialContent, typeContent } = form;
  const { name, description, mainModelId, subModels, mainAreas, raw, knownTitles } = form.draft;
  const initialImages = useChapterImages(initialContent);
  const shownAreas = useMemo(() => activeAreas(mainAreas), [mainAreas]);
  const [areaPick, setAreaPick] = useState<{ key: string; row: string; modelId: string }>();
  const preview = usePreviewEntry();
  // CH-081: the page with the versions stands over the editor, which stays mounted under it.
  const versions = useVersionsEntry(basePath, chapter?.id, preview.open);
  const { mode } = versions;
  const [open, setOpen] = useState<Open>(null);
  // #248, CRS-023: who a draft is published for, chosen in the publish dialog (it starts from the chapter's access).
  // A refused publish starts from the refused choice, never silently from "all signed-in".
  const [choice, setChoice] = useState<PublishChoice>(props.choice ?? DEFAULT_CHOICE);
  const [choiceProblem, setChoiceProblem] = useState<ChoiceProblem | null>(null);
  // The chapter's access as the dialog read it; null: not confirmable (PublishAccess says why).
  // Until the form of readers is there and says otherwise: nothing is published that was not shown (#527).
  const [readers, setReaders] = useState<ChapterReaders | null>(null);
  const [picker, setPicker] = useState<(PickerTarget & { headingId: string | null }) | null>(null);
  const [areaRequest, setAreaRequest] = useState<{ current: AreaRef | null } | undefined>(undefined);
  const [returnFocus, setReturnFocus] = useState<{ to: string }>();
  const [reloadFailed, setReloadFailed] = useState<object>();
  const [reloading, setReloading] = useState(false);
  const [editorFailed, setEditorFailed] = useState(false);
  const editorRef = useRef<ContentEditorHandle>(null);
  const blockedRef = useRef<HTMLDivElement>(null);
  const publishFailedRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const reloadedRef = useRef<HTMLDivElement>(null);
  const reloadFailedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reloaded) reloadedRef.current?.focus();
  }, [reloaded]);
  useEffect(() => {
    if (reloadFailed) reloadFailedRef.current?.focus();
  }, [reloadFailed]);
  // The conflict dialog opens after a request, while its button was disabled: the dialog has nothing to return to.
  useEffect(() => {
    if (!returnFocus) return;
    const opener = document.querySelector<HTMLElement>(`[data-opens="${returnFocus.to}"]`);
    opener?.focus();
    // A narrow bar keeps some of them in its menu: the menu's button takes the keyboard instead.
    if (document.activeElement !== opener) focusBarMenu();
  }, [returnFocus]);
  useOpenerReturn(openerRef, versions.open, setReturnFocus);
  useEffect(() => {
    if (restored) restoredRef.current?.focus();
  }, [restored]);

  const {
    modelIds,
    models,
    error: modelsError,
    catalog,
    areasReady,
    nameOf,
    areaName,
    rememberName,
    savedSubchapterModels,
    savedMainAreas,
  } = useChapterModels({ mainModelId, subModels, chapter, historyOpen: versions.open });

  // The last document the schema accepted: the rows and the preview keep showing it while a block is being fixed.
  // (Adjusted while rendering, React's pattern for state derived from a changed value: no effect, no extra commit.)
  const [lastGood, setLastGood] = useState<ChapterContent>(initialContent);
  // CH-035: the targets of the internal links of that document that do not exist (looked up once per target), CH-070
  // the drafts and the chapters its readers may not all open; the readers are for whoever manages the access to see.
  const { missing: missingTargets, draft: draftTargets } = useTargetStates(lastGood, chapter?.id);
  const grants = useListChapterAccessGrants(chapter?.id ?? '', {
    query: { enabled: Boolean(chapter?.id) && manages && distinctTargets(lastGood).some((x) => x.kind === 'chapter') },
  });
  // A draft's readers are also the ones chosen for publishing it, so Kontrola and the dialog say the same.
  const reach = useRestrictedTargets(
    lastGood,
    manages ? linkReaders(grants.data ?? [], published ? undefined : choice) : null,
    chapter?.id,
  );
  const restrictedTargets = reach.restricted;
  /** CH-070: what has not been judged is said, in Kontrola and in the publish dialog. */
  const linkNotes = [
    ...(reach.pending || grants.isLoading ? [t('editor.check.checkingLinks')] : []),
    ...(hasUnjudgedTargets(lastGood) ? [t('editor.check.linksUnjudged')] : []),
  ];

  const check = useMemo(
    () =>
      checkEditor({
        title: name,
        raw,
        mainModelId,
        subchapterModels: subModels,
        mainAreas,
        areas: catalog.index,
        areasReady,
        knownTitles,
        missingTargets,
        draftTargets,
        restrictedTargets,
      }),
    [
      name,
      raw,
      mainModelId,
      subModels,
      mainAreas,
      catalog.index,
      areasReady,
      knownTitles,
      missingTargets,
      draftTargets,
      restrictedTargets,
    ],
  );
  if (check.content && check.content !== lastGood) setLastGood(check.content);
  const rows = useMemo(() => buildOutline(lastGood).subchapters.map((s) => ({ id: s.id, title: s.title })), [lastGood]);

  const findings = check.findings;
  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const sentence = (f: EditorFinding) => findingText(t, f, nameOf, areaName);

  const rowName = (key: string) => {
    if (key === '') return t('editor.models.intro');
    const index = rows.findIndex((r) => r.id === key);
    const title = (index < 0 ? knownTitles[key] : rows[index]!.title) || t('editor.models.untitled');
    return index < 0 ? title : t('editor.models.row', { number: index + 1, title });
  };

  const dropped = droppedAreas(mainAreas, rows);
  const undo = undoPlan(form.draft, rows);

  const save = useChapterSave({
    chapter,
    basePath,
    events,
    form,
    check: (latest) =>
      checkEditor({
        title: name,
        raw: latest,
        mainModelId,
        subchapterModels: subModels,
        mainAreas,
        areas: catalog.index,
        areasReady,
        knownTitles,
        missingTargets,
        draftTargets,
        restrictedTargets,
      }),
    areasReady,
    choice,
    covered: open !== null,
    setOpen,
    onAskReaders: () => {
      setChoiceProblem(null);
      setOpen('publish');
    },
    setRefused,
    editorRef,
    blockedRef,
    restored: restored !== undefined,
    stayed,
    onRestore,
    onStay,
    onCreated,
    unknownRef,
    lostRef,
    createRef,
  });
  const { saving, blocked, dirty, sending, guard, takesLong, localDraft, requestSave } = save;
  const { publishFailure, picturesLost, conflict, refusal, differencesShown } = save.state;
  // The button that had the focus is gone or was disabled meanwhile: the notice takes it instead of <body>.
  useEffect(() => {
    if (publishFailure) publishFailedRef.current?.focus();
  }, [publishFailure]);
  const { onImported, onVersionRestored, onUnpublished } = useReplacedChapter({
    events,
    onStay,
    guard,
    localDraft,
    reload,
    openerRef,
    close: versions.close,
  });

  /** #756: what was typed just before is the page's first, so that it is stored beside the restored text. */
  const restoreLocalDraft = () => {
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- restore() reads what the page holds: the text goes first
    flushSync(() => editorRef.current?.flush());
    localDraft.restore();
  };

  const onAreaLinkRequest = useCallback((current: AreaRef | null) => setAreaRequest({ current }), []);
  const onEditorError = useCallback(() => setEditorFailed(true), []);

  const goToBlock = (blockId: string, areaLink?: AreaLinkTarget) => {
    afterPreview(() => editorRef.current?.focusBlock(blockId, areaLink));
  };
  /** A broken area link's finding selects that link, so the area link shortcut can fix it (#390, CH-039). */
  const brokenLinkOf = (f: EditorFinding): AreaLinkTarget | undefined => {
    if (f.code !== 'AREA_LINK_MISSING') return undefined;
    const { text, modelId, textureId, areaId } = f.params ?? {};
    return typeof text === 'string' &&
      typeof modelId === 'string' &&
      typeof textureId === 'string' &&
      typeof areaId === 'string'
      ? { text, area: { modelId, textureId, areaId } }
      : undefined;
  };
  const focusPreviewToggle = useCallback(() => {
    const toggle = document.getElementById(`${baseId}-preview-toggle`);
    toggle?.focus();
    // A narrow bar keeps the preview toggle in its menu: the menu's button takes the keyboard instead (#660).
    if (toggle && document.activeElement !== toggle) focusBarMenu();
  }, [baseId]);

  /** Where the author was when the student preview was opened. */
  const placeRef = useRef<ReturnType<typeof placeNow>>(undefined);
  /** What was asked for under the preview (a finding's "Přejít"): done once it has closed, instead of going back. */
  const afterRef = useRef<() => void>(undefined);
  function afterPreview(run: () => void) {
    if (mode === 'edit') return run();
    afterRef.current = run;
    preview.close();
  }
  // Forward opens the preview again: the place is the one of that moment, read before the page is drawn anew.
  const { token } = preview;
  useEffect(() => {
    const again = () => {
      if (markOf(window.history.state?.usr) === token) placeRef.current = placeNow();
    };
    // Before the router hears of the step: React draws the preview within the `popstate` itself.
    window.addEventListener(HISTORY_STEP_EVENT, again);
    return () => window.removeEventListener(HISTORY_STEP_EVENT, again);
  }, [token]);
  useLayoutEffect(() => {
    const place = placeRef.current;
    const after = afterRef.current;
    if (mode !== 'edit' || !place) return;
    placeRef.current = afterRef.current = undefined;
    if (after) return after();
    // A frame later: after the shell's own move of the focus for the step back.
    requestAnimationFrame(() => {
      window.scrollTo(place.x, place.y);
      if (place.focus instanceof HTMLElement && place.focus.isConnected && place.focus !== document.body)
        place.focus.focus({ preventScroll: true });
      // The page's actions, the button among them, are drawn anew after the versions.
      else if (place.opener) document.querySelector<HTMLElement>(place.opener)?.focus({ preventScroll: true });
      else focusPreviewToggle();
    });
  }, [mode, focusPreviewToggle]);

  // #443: "Zahodit" unmounts the offer with the focused button; the keyboard goes on in the name field (the first input of
  // the form), or, while the student preview hides the form, on the preview toggle ("Zpět k úpravám").
  const sectionsRef = useRef<HTMLDivElement>(null);
  const discardLocalDraft = () => {
    localDraft.discard();
    const sections = sectionsRef.current;
    if (sections && !sections.hidden) sections.querySelector('input')?.focus();
    else focusPreviewToggle();
  };
  /** Opens the subchapter of a finding first, when only one is shown, then focuses its place in the models. */
  const toModels = (blockId: string | undefined, id: string) => {
    afterPreview(() => showModels(blockId, id));
  };
  const showModels = (blockId: string | undefined, id: string) => {
    // The row of a part stands in the outline under the shown part.
    if (blockId !== undefined) {
      editorRef.current?.showBlock(blockId);
      editorRef.current?.showOutline();
    }
    // The shown part is drawn some renders after the editor was asked for it.
    const focusDrawn = (frames: number) =>
      requestAnimationFrame(() => {
        const place = document.getElementById(id);
        if (place) place.focus();
        else if (frames > 0) focusDrawn(frames - 1);
      });
    focusDrawn(30);
  };
  /** What is only not filled in yet, in a word; after a refused save it is an error like any other. */
  const todoWord = (code: EditorFinding['code']) =>
    code === 'CHAPTER_TITLE_EMPTY'
      ? t('editor.check.todo.name')
      : code === 'CHAPTER_MAIN_MODEL_MISSING'
        ? t('editor.check.todo.model')
        : code === 'CHAPTER_CONTENT_EMPTY'
          ? t('editor.check.todo.text')
          : undefined;
  const toField = (selector: string) => () =>
    afterPreview(() => requestAnimationFrame(() => sectionsRef.current?.querySelector<HTMLElement>(selector)?.focus()));
  // Ids of the listed findings: the same one keeps its id while others before it come and go.
  const seen = new Map<string, number>();
  const checkItem = (f: EditorFinding): CheckItem => {
    const panel = `${baseId}-${MODELS_ANCHOR}`;
    const row = () => modelRowId(panel, f.blockId ?? '');
    const modelLink =
      f.code === 'SUBCHAPTER_WITHOUT_MODEL' || f.code === 'CHAPTER_MAIN_MODEL_MISSING'
        ? {
            label: t('editor.check.assign'),
            // eslint-disable-next-line react-hooks/refs -- the editor is reached on press, not during render
            onPress: () => toModels(f.blockId, f.code === 'SUBCHAPTER_WITHOUT_MODEL' ? row() : panel),
          }
        : undefined;
    const blockLink = f.blockId
      ? // eslint-disable-next-line react-hooks/refs -- the editor is reached on press, not during render
        { label: t('editor.check.goTo'), onPress: () => goToBlock(f.blockId!, brokenLinkOf(f)) }
      : undefined;
    // CH-051: a lost main area is fixed at the subchapter's row, not in its text.
    const areaLink =
      f.code === 'MAIN_AREA_MISSING'
        ? {
            label: t('editor.check.goTo'),
            onPress: () => toModels(f.blockId ?? '', row()),
          }
        : undefined;
    const field =
      f.code === 'CHAPTER_TITLE_EMPTY' ? 'input' : f.code === 'CHAPTER_CONTENT_EMPTY' ? '[contenteditable]' : undefined;
    const fieldLink = field ? { label: t('editor.check.goTo'), onPress: toField(field) } : undefined;
    const link = modelLink ?? areaLink ?? blockLink ?? fieldLink;
    const of = `${f.severity}-${f.code}-${f.blockId ?? ''}`;
    const nth = seen.get(of) ?? 0;
    seen.set(of, nth + 1);
    return {
      id: `${of}-${nth}`,
      severity: f.severity,
      text: sentence(f),
      kind: t('editor.check.kind', { code: f.code }),
      todo: blocked ? undefined : todoWord(f.code),
      ...(link ? { link } : {}),
    };
  };
  const items: CheckItem[] = [...refused, ...findings]
    // The name first: it is the first field, and the line of what is left goes as the form does.
    .sort((a, b) => Number(b.code === 'CHAPTER_TITLE_EMPTY') - Number(a.code === 'CHAPTER_TITLE_EMPTY'))
    // eslint-disable-next-line react-hooks/refs -- checkItem only builds the handlers, nothing is read now
    .map(checkItem);
  const blockedFindings = [...refused, ...errors];
  /** The subchapters (`''` = the introduction) that hold an error; what is only not filled in yet is none. */
  const faulty = new Set<string>();
  {
    const subchapters = buildOutline(lastGood).subchapters;
    for (const { code, blockId } of blocked ? blockedFindings : errors) {
      if (!blocked && todoWord(code) !== undefined) continue;
      if (blockId) faulty.add(subchapters.find((s) => s.blockIds.includes(blockId))?.id ?? '');
      else if (code === 'MAIN_AREA_MISSING') faulty.add('');
    }
  }
  /** Those with a warning; "has no model" would sit on nearly every one and stays in the list. */
  const warned = new Set<string>();
  {
    const subchapters = buildOutline(lastGood).subchapters;
    for (const { code, blockId } of warnings) {
      if (code !== 'SUBCHAPTER_WITHOUT_MODEL' && lastGood.blocks.some((b) => b.id === blockId))
        warned.add(subchapters.find((s) => s.blockIds.includes(blockId!))?.id ?? '');
    }
  }
  if (!areasReady)
    items.push({ id: 'areas-checking', severity: 'ok', text: t('editor.check.checkingAreas'), keep: true });
  for (const text of linkNotes) items.push({ id: text, severity: 'info', text, keep: true });

  function closeConflict() {
    setOpen(null);
    setReturnFocus({ to: save.returnsTo() });
  }

  async function loadCurrent() {
    setReloading(true);
    const loaded = await reload();
    setReloading(false);
    setReloadFailed(loaded ? undefined : {});
  }

  const subchapterCount = rows.length;
  const cancel = () => guard.go(chapter?.id ? hrefs.detail(basePath, chapter.id) : hrefs.list(basePath));
  /** The preview is being got ready: a second press does not add a second entry. */
  const openingRef = useRef(false);
  // A save on its way (the press that started it waited for a picture): the preview gives way. A new chapter takes its
  // address in this history entry, and what a save says stands on the editor's page.
  useEffect(() => {
    if (preview.open && save.sending) preview.close();
  }, [preview, save.sending]);
  const togglePreview = () => {
    if (mode === 'preview') return preview.close();
    if (openingRef.current) return;
    openingRef.current = true;
    // Read before anything of the page is hidden: closing the preview leads back here.
    placeRef.current = placeNow();
    void save
      .currentCheck()
      // Not for an editor left meanwhile.
      .then(() => sectionsRef.current && preview.show())
      .finally(() => (openingRef.current = false));
  };
  const openVersions = () => {
    save.openedFrom('history');
    placeRef.current = placeNow('[data-opens="history"]');
    // The editor's last keys are read first: the page says whether there are unsaved changes.
    void save.currentCheck().then(() => sectionsRef.current && versions.show());
  };
  const title = versions.title(editing);
  // The outline stands beside the text with the chapter's model and the shown part's (CH-060); without an editor the
  // whole panel of models stands in the page.
  const modelsPanel = (show?: 'main' | 'rows') => (
    <ModelsPanel
      show={show}
      only={show === 'rows' ? (part ?? undefined) : undefined}
      id={`${baseId}-${MODELS_ANCHOR}`}
      rows={rows}
      mainModelId={mainModelId}
      subchapterModels={subModels}
      nameOf={nameOf}
      models={models}
      orphans={findings
        .filter((f) => f.code === 'SUBCHAPTER_MODEL_ORPHANED' || f.code === 'SUBCHAPTER_MAIN_AREA_ORPHANED')
        .map(sentence)}
      mainAreas={shownAreas}
      choices={catalog.choices}
      areasReady={areasReady}
      intro={buildOutline(lastGood).introBlockIds.length > 0 || Object.hasOwn(mainAreas, '')}
      dropped={dropped.map(({ key, dropped }) => ({ key, row: rowName(key), area: dropped.name }))}
      undo={undo && { back: undo.back, run: () => form.undoModelChange(rows, areaName) }}
      onChooseArea={(key, row, modelId) => setAreaPick({ key, row, modelId })}
      onRemoveArea={form.removeMainArea}
      loadError={modelsError ? problemText(modelsError) : null}
      onPick={({ headingId, title: rowTitle, selectedId }) =>
        setPicker({ headingId, subchapterTitle: rowTitle, ...(selectedId ? { selectedId } : {}) })
      }
      onRemove={(headingId) => form.removeSubchapterModel(headingId, areaName)}
      faulty={faulty}
      mainMissing={blocked && !mainModelId}
    />
  );
  const thumbs = new Map(
    Object.entries(subModels).map(([key, modelId]) => [
      key,
      { modelId, pictureId: models.find((m) => m.id === modelId)?.pictureId },
    ]),
  );
  // By subchapter, the name and the description stand above the introduction (or the first subchapter) only; an empty
  // name is always in sight. Elsewhere the name is said in one line.
  const firstPart = buildOutline(lastGood).introBlockIds.length > 0 ? '' : rows[0]?.id;
  const basicsHidden = byPart && !editorFailed && !!part && part !== firstPart && name.trim() !== '';

  return (
    <Page
      title={title}
      actions={
        versions.open ? (
          <Button variant="secondary" onPress={versions.close}>
            {t('editor.actions.backToEdit')}
          </Button>
        ) : editing ? (
          <>
            {/* Not while a save is on its way: its end may leave the editor. */}
            <Button variant="quiet" data-opens="history" isDisabled={save.saving !== null} onPress={openVersions}>
              {t('editor.actions.history')}
            </Button>
            {moodleImport ? (
              <Button variant="quiet" data-opens="import" onPress={() => setOpen('import')}>
                {t('import.open')}
              </Button>
            ) : null}
            {manages ? (
              <Button variant="quiet" data-opens="delete" onPress={() => (save.forgetFailure(), setOpen('delete'))}>
                {t('editor.actions.delete')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <VersionsSlot
        open={versions.open}
        chapter={chapter}
        lostRef={restoreRef}
        // A stored draft on offer is dropped by a restore as well.
        dirty={dirty || localDraft.offer !== null}
        onRestored={onVersionRestored}
        onConflict={(error) => {
          save.openedFrom('restore');
          void save.openConflict(error);
        }}
        subchapterModels={savedSubchapterModels}
        mainAreas={savedMainAreas}
      />
      <div className={styles.editor} hidden={versions.open}>
        <DeleteFailure failure={save.failure} />
        {published && chapter?.id ? (
          <Suspense>
            <QuietSampleNote chapterId={chapter.id} />
          </Suspense>
        ) : null}
        {reloadFailed ? (
          <div ref={reloadFailedRef} tabIndex={-1}>
            <Notification
              tone="danger"
              live="off"
              title={t('editor.reloadFailed.title')}
              action={
                <Button
                  variant="secondary"
                  isPending={reloading}
                  pendingLabel={t('editor.loading')}
                  onPress={() => void loadCurrent()}
                >
                  {t('common.retry')}
                </Button>
              }
            >
              {t('editor.reloadFailed.text')}
            </Notification>
          </div>
        ) : reloaded ? (
          <div ref={reloadedRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('editor.reloaded.title')}>
              {t('editor.reloaded.text')}
            </Notification>
          </div>
        ) : null}

        {restored ? (
          <div ref={restoredRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('editor.restored.title')}>
              {t('editor.restored.text')}
            </Notification>
          </div>
        ) : null}

        {localDraft.offer ? (
          <LocalDraftOffer
            // The next offer is a new notice: a second press meant for this one does not answer it.
            key={localDraft.offer.savedAt}
            title={t('editor.localDraft.title', { when: format.dateTime(new Date(localDraft.offer.savedAt)) })}
            warning={
              localDraft.offer.failed
                ? localDraft.offer.full
                  ? t('editor.localDraft.full')
                  : t('editor.localDraft.failed')
                : localDraft.offer.outdated
                  ? t('editor.localDraft.outdated')
                  : undefined
            }
            restoreLabel={t('editor.localDraft.restore')}
            discardLabel={t('editor.localDraft.discard')}
            onRestore={restoreLocalDraft}
            onDiscard={discardLocalDraft}
          />
        ) : null}

        {mode === 'preview' ? (
          check.content ? (
            <PreviewBoundary fallback={<Notification tone="danger" title={t('editor.preview.failed')} />}>
              <LazySection
                name={t('editor.actions.preview')}
                fallback={<Skeleton label={t('editor.preview.loading')} rows={6} variant="text" />}
              >
                <StudentPreview
                  name={name}
                  description={description}
                  content={check.content}
                  mainModelId={mainModelId}
                  subchapterModels={subModels}
                  mainAreas={shownAreas}
                  models={models}
                  modelsLoading={!areasReady && !modelsError}
                  chapterId={chapter?.id}
                  basePath={basePath}
                  dirty={dirty}
                  onClose={preview.close}
                />
              </LazySection>
            </PreviewBoundary>
          ) : (
            <Notification tone="warning" title={t('editor.preview.invalid')} />
          )
        ) : null}

        {/* Hidden, not unmounted, during the preview: the editor keeps its state (undo history, caret). */}
        <div ref={sectionsRef} hidden={mode === 'preview'} className={styles.layout}>
          {editorFailed ? null : (
            <>
              <div ref={setSideSlot} className={styles.side} />
              {narrow ? null : (
                <SidePanelEdge
                  folded={false}
                  labels={{
                    width: t('common:sidePanel.width'),
                    value: (percent) => t('common:sidePanel.value', { percent }),
                    // Nothing folds the outline: there is no handle.
                    fold: '',
                    unfold: '',
                  }}
                />
              )}
            </>
          )}
          <div className={styles.sections}>
            {basicsHidden ? <p className={styles.chapterName}>{name}</p> : null}
            <section className={styles.basics} aria-labelledby={`${baseId}-basics`} hidden={basicsHidden}>
              <h2 id={`${baseId}-basics`} className={styles.visuallyHidden}>
                {t('editor.basics.title')}
              </h2>
              <TextField
                label={t('editor.basics.name')}
                value={name}
                onChange={form.typeName}
                isRequired
                maxLength={200}
                {...(findings.some((f) => f.code === 'CHAPTER_TITLE_EMPTY') && blocked
                  ? { isInvalid: true, errorMessage: t('editor.findings.CHAPTER_TITLE_EMPTY') }
                  : {})}
              />
              <TextField
                label={t('editor.basics.description')}
                description={t('editor.basics.descriptionHint')}
                value={description}
                onChange={form.typeDescription}
                maxLength={2000}
              />
            </section>

            <section className={styles.sections} aria-labelledby={`${baseId}-content`}>
              <h2 id={`${baseId}-content`} className={styles.visuallyHidden}>
                {t('editor.content.title')}
              </h2>
              {blocked && errors.some((f) => f.code === 'CHAPTER_CONTENT_EMPTY') ? (
                <p className={styles.lost}>{t('editor.findings.CHAPTER_CONTENT_EMPTY')}</p>
              ) : null}
              {editorFailed ? (
                <Notification tone="danger" title={t('editor.content.failed.title')}>
                  {t('editor.content.failed.text')}
                </Notification>
              ) : (
                // Only the editor's own load is retried: a running one would start again from the stored content (#527).
                <LazySection
                  name={t('editor.content.title')}
                  holdsInput={() => editorRef.current !== null}
                  fallback={<Skeleton label={t('editor.content.loading')} rows={6} variant="text" />}
                >
                  {/* R58: the editor starts once the stored images are loaded (it reads its start once). */}
                  {initialImages.ready ? (
                    <ContentEditor
                      ref={editorRef}
                      initial={initialContent}
                      imageUrls={initialImages.urls}
                      label={t('editor.content.label')}
                      onChange={typeContent}
                      onPending={form.startTyping}
                      onAreaLinkRequest={onAreaLinkRequest}
                      onError={onEditorError}
                      byPart={byPart}
                      onByPartChange={onByPartChange}
                      onPartChange={setPart}
                      head={modelsPanel('main')}
                      aside={modelsPanel('rows')}
                      thumbs={thumbs}
                      sideSlot={sideSlot}
                      faulty={faulty}
                      warned={warned}
                    />
                  ) : (
                    <Skeleton label={t('editor.content.loading')} rows={6} variant="text" />
                  )}
                </LazySection>
              )}
              <p className={styles.muted}>{t('editor.content.hint')}</p>
            </section>

            {editorFailed ? modelsPanel() : null}
          </div>
        </div>
        <EditorActionBar
          editing={editing}
          stayed={stayed}
          published={published}
          manages={manages}
          dirty={dirty}
          saving={saving}
          takesLong={takesLong}
          notices={
            <SaveNotices
              editing={editing}
              publishFailure={publishFailure}
              blocked={blocked}
              picturesLost={picturesLost}
              // eslint-disable-next-line react-hooks/refs -- as above
              findings={blockedFindings.map(checkItem)}
              failure={save.failure}
              publishFailedRef={publishFailedRef}
              blockedRef={blockedRef}
            />
          }
          check={
            <CheckPanel
              flat
              title={t('editor.check.title')}
              items={items}
              summary={(counts) => t('editor.check.summary', counts)}
              remaining={t('editor.check.remaining')}
              listLabel={t('editor.check.list')}
              severityLabels={{
                error: t('editor.check.severity.error'),
                warning: t('editor.check.severity.warning'),
                ok: t('editor.check.severity.ok'),
              }}
              hint={t('editor.check.hint')}
            />
          }
          subchapters={subchapterCount}
          models={modelIds.length}
          previewing={mode === 'preview'}
          previewToggleId={`${baseId}-preview-toggle`}
          onCancel={cancel}
          onTogglePreview={togglePreview}
          onUnpublish={() => {
            save.forgetFailure();
            save.openedFrom('unpublish');
            setOpen('unpublish');
          }}
          onSave={(intent) => void requestSave(intent)}
        />
      </div>

      <ModelPicker
        target={picker}
        ownDraftsOf={published ? undefined : viewer.user?.id}
        onClose={() => setPicker(null)}
        onSelect={(model) => {
          rememberName(model);
          if (picker?.headingId) form.chooseSubchapterModel(picker.headingId, model.id, areaName);
          else form.chooseMainModel(model.id, areaName);
          setPicker(null);
        }}
      />

      <AreaLinkDialog
        request={areaRequest}
        choices={catalog.choices}
        fresh={areasReady}
        onClose={() => setAreaRequest(undefined)}
        onConfirm={(area) => editorRef.current?.insertAreaLink(area)}
      />

      {areaPick ? (
        <AreaLinkDialog
          request={{
            current: areaAt(shownAreas, areaPick.key)
              ? { modelId: areaPick.modelId, ...areaAt(shownAreas, areaPick.key)! }
              : null,
          }}
          choices={catalog.choices.filter((c) => c.modelId === areaPick.modelId)}
          fresh={areasReady}
          oneModel={{
            title: t('editor.mainArea.title', { row: areaPick.row }),
            confirm: t('editor.mainArea.confirm'),
          }}
          onClose={() => setAreaPick(undefined)}
          onConfirm={(area) => form.chooseMainArea(areaPick.key, area)}
        />
      ) : null}

      <PublishDialog
        isOpen={open === 'publish'}
        onClose={() => setOpen(null)}
        published={published}
        chapterId={chapter?.id}
        content={check.content}
        warnings={warnings}
        notes={linkNotes}
        sentence={sentence}
        choice={choice}
        choiceProblem={choiceProblem}
        refusal={refusal}
        readers={readers}
        onChoiceChange={(next) => {
          setChoice(next);
          setChoiceProblem(null);
          save.forgetRefusal();
        }}
        onChoiceProblem={setChoiceProblem}
        onReadersChange={setReaders}
        onPublish={(content, access, toNobody) => void save.publish(content, access, toNobody)}
      />

      {open === 'unpublish' && chapter ? (
        <LazySection onClose={() => setOpen(null)} fallback={null}>
          <UnpublishChapterDialog
            chapter={chapter}
            dirty={dirty}
            onClose={() => setOpen(null)}
            onUnpublished={(next) => {
              setOpen(null);
              onUnpublished({ ...next, myRight: chapter.myRight });
              // The pressed button is gone with the publication: "Uložit koncept" stands there now.
              setReturnFocus({ to: 'draft' });
            }}
            onConflict={(error) => void save.openConflict(error)}
            onUnknown={save.unpublishLost}
            alone={save.alone}
          />
        </LazySection>
      ) : null}

      <ConflictDialog
        isOpen={open === 'conflict'}
        onClose={closeConflict}
        onReload={() => void loadCurrent()}
        unsettled={conflict.about === 'publish' ? conflict : null}
        by={conflict.by}
        moved={conflict.about === 'write' && conflict.moved}
        kept={conflict.about === 'write' && conflict.kept}
        dirty={dirty}
        chapterId={chapter?.id}
        mine={raw}
        showDiff={differencesShown}
        onShowDiff={save.showDifferences}
      />

      {open === 'import' && chapter?.id ? (
        <ImportChapterDialog
          chapterId={chapter.id}
          chapter={chapter}
          dirty={dirty}
          onClose={() => setOpen(null)}
          onImported={onImported}
        />
      ) : null}

      <DeleteChapterDialog
        isOpen={open === 'delete'}
        onClose={() => setOpen(null)}
        chapter={chapter}
        isPending={saving === 'delete'}
        onConfirm={() => void save.remove()}
      />

      <EditorLeaveDialog
        isOpen={guard.pending !== null}
        published={published}
        sending={sending}
        onStay={guard.stay}
        // An explicit "Odejít bez uložení" is a deliberate discard: the local record goes too (a closed tab keeps it).
        onLeave={() => {
          // #715: left during a save, the text is not discarded: the save may still fail.
          if (!sending) localDraft.clear();
          guard.leave();
        }}
        onSave={() => void guard.saveThenLeave(() => requestSave('draft'))}
      />
    </Page>
  );
}
