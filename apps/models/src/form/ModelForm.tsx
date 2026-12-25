import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  ApiError,
  createdItem,
  editorQuery,
  editorQueryKey,
  followOperation,
  isApiError,
  isStored,
  failureOutcome,
  isUnanswered,
  sameContent,
  sendCreate,
  isServerFault,
  sendSave,
  answerWithin,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
import { getOperation } from '@mish/api-client/operations';
import {
  createModel,
  getGetModelQueryKey,
  getListModelsQueryKey,
  getModel,
  previewModelImpact,
  publishModel,
  updateModel,
  useGetModel,
  type AreaMapping,
  type Model,
  type ModelInput,
  type ModelOrientation,
} from '@mish/api-client/models';
import type { Operation } from '@mish/api-client/operations';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { useCreatedForm, useLeaveGuard } from '@mish/ui/leave-guard';
import { revealNotice, SaveBar } from '@mish/ui/save-bar';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { DropZone, FileGroup } from '@mish/ui/drop-zone';
import { FileList, FileRow, type FileStatus } from '@mish/ui/file-list';
import {
  Notification,
  usePageRetryFocus,
  useFailureFocus,
  LazySection,
  lazyRetry,
  LazyDialog,
} from '@mish/ui/notification';
import { Progress } from '@mish/ui/progress';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { useAreaColorChecks } from './areaColors';
import { KeepFocus } from './KeepFocus';
import { parseAreasCsv } from '@mish/model-files';
import {
  buildTree,
  formFindings,
  isBackground,
  mainKeyFor,
  modelEntry,
  previewOf,
  sameAsStored,
  sameStoredFiles,
  storedEntries,
  storedMode,
  toApiTree,
  toStoredTree,
  withReplacements,
  type ApiFileNode,
  type FileEntry,
  type FormFinding,
  type GlbTextureMode,
} from './files';
import { findingText, serverReason } from './findingText';
import { needsDialog, promotesOtherTexture } from './impact';
import { ImpactDialog, type PendingImpact } from './ImpactDialog';
import { OrientationField, sameOrientation } from './OrientationField';
import { useUploads, type PendingConflict } from './useUploads';
import styles from './ModelForm.module.css';

const MB = 1024 * 1024;
const createUnknown = { type: 'about:blank', title: 'CREATE_UNKNOWN', status: 500, code: 'CREATE_UNKNOWN' };
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

/** A read of the model is waited for no longer than a write (#715). */
const readModel = (id: string) => answerWithin(getModel(id));

type Saving = null | { publish: boolean; operation?: Operation };

/** Published by a publish of `version` (which adds one), or already published at that version. */
const publishedAt = (model: Model, version: number) =>
  model.state === 'published' && (model.version === version || model.version === version + 1);

/** What a save with new files sent: the entries and the tree made of them. */
interface Unsettled {
  sent: readonly FileEntry[];
  tree: ApiFileNode;
}

/** The refusal the server would give, met before anything is sent. */
const refused = (code: 'MODEL_PROCESSING' | 'VERSION_CONFLICT') =>
  new ApiError({ type: 'about:blank', title: code, status: 409, code });

/** A refusal of one file of the tree: it is unknown to the server, or the file it replaces is not current. */
const isFileGone = (e: { code: string; params?: object }) =>
  e.code === 'UPLOAD_UNKNOWN' ||
  (e.code === 'REPLACES_UPLOAD_INVALID' && (e.params as { reason?: string })?.reason === 'NOT_CURRENT_TEXTURE');

/** The upload of the node a field error's pointer leads to (`/files/relatedFiles/1/uploadId`); `/files` names none. */
function uploadAt(tree: ApiFileNode, pointer: string): string | undefined {
  if (!pointer.endsWith('UploadId') && !pointer.endsWith('/uploadId')) return undefined;
  const steps = [...pointer.matchAll(/\/relatedFiles\/(\d+)/g)];
  return steps.reduce<ApiFileNode | undefined>((node, step) => node?.relatedFiles?.[Number(step[1])], tree)?.uploadId;
}

/**
 * `/models/new` (teacher, guarded in App): upload a new model (#23, #44, #86, boards MNahrani, MAntivir, MStavy2).
 * `/models/:modelId/edit` (teacher or admin; only the owner or an admin may save, D1). One page for both, so
 * that the form which creates a model can go on under its edit address.
 */
export function ModelFormPage(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  const { Page, NotFound, basePath } = props;
  const viewer = useViewer();
  const problemText = useProblemText();
  const id = useParams().modelId;
  const modelId = id ?? '';
  // A model this form has just created is not read: the form has it.
  const form = useCreatedForm(id);
  const query = useGetModel(modelId, {
    query: { ...editorQuery(editorQueryKey(getGetModelQueryKey(modelId))), enabled: id !== undefined && !form.own },
  });
  // The version "Načíst aktuální verzi" read (#638): the form it starts says so and takes the focus.
  // Counted: the version read may be the one the form has, when only the files under it changed (#703).
  const [reloaded, setReloaded] = useState<{ version: number | undefined; count: number }>();
  const reload = () =>
    query.refetch().then((result) => {
      if (result.isSuccess) setReloaded((last) => ({ version: result.data.version, count: (last?.count ?? 0) + 1 }));
      return result.error;
    });
  const model = query.data;
  // #443: after a pressed "Zkusit znovu" the keyboard goes to the page's h1, or back to the button when it fails again.
  const retryFocus = usePageRetryFocus(model !== undefined, query.isError && !model);
  // Only without the model: a later read that fails never takes the form and its typed text away.
  if (!model && query.isError && isApiError(query.error) && [400, 404].includes(query.error.status))
    return <NotFound />;
  if (form.own && model) form.release();
  if (id === undefined || (form.own && !model))
    return <ModelForm key={form.key} {...props} onCreated={form.setCreated} reload={reload} />;
  if (!model)
    return (
      <Page title={t('edit.title')}>
        {query.isError ? (
          <Notification
            tone="danger"
            title={t('detail.error')}
            action={
              isApiError(query.error) && query.error.status === 403 ? undefined : (
                <Button
                  variant="secondary"
                  id={retryFocus.retryId}
                  onPress={(event) => retryFocus.arm(event.target, query.refetch())}
                >
                  {t('common.retry')}
                </Button>
              )
            }
          >
            {problemText(query.error)}
          </Notification>
        ) : (
          <Skeleton label={t('detail.loading')} rows={4} />
        )}
      </Page>
    );
  if (!viewer.canManage(model))
    return (
      <Page title={t('edit.titleOf', { name: model.name ?? t('common.unnamed') })}>
        <Notification tone="info" title={t('edit.notOwner.title', { author: model.creatorName ?? '' })}>
          {t('edit.notOwner.text')} <Link to={hrefs.detail(basePath, modelId)}>{t('edit.backToDetail')}</Link>
        </Notification>
      </Page>
    );
  // A new version, and a conflict reload, start the form again from the server's data.
  return (
    <ModelForm
      key={`${model.id}-${model.version}-${reloaded?.count ?? 0}`}
      {...props}
      model={model}
      reloaded={reloaded !== undefined && reloaded.version === model.version}
      onCreated={form.setCreated}
      reload={reload}
    />
  );
}

/** The model preview of the form (#241): its own chunk with the viewer, loaded only when the teacher opens it. */
const FormPreview = lazyRetry(() => import('./FormPreview'));

/** How long a row a Kontrola link led to stays marked (#241). */
export const HIGHLIGHT_MS = 4000;

/** Areas of each stored CSV (by its file id), from the detail's `csvContent` of the texture it belongs to. */
function storedAreas(model: Model | undefined): (csvId: string) => number | undefined {
  const counts = new Map<string, number>();
  for (const texture of model?.model?.relatedFiles ?? []) {
    const csv = (texture.relatedFiles ?? []).find((f) => f.senseType === 'CSV_FILE');
    const content = model?.otherTextures?.find((t) => t.textureFileId === texture.id)?.csvContent;
    if (csv?.id && content) counts.set(csv.id, parseAreasCsv(content).areas.length);
  }
  return (csvId) => counts.get(csvId);
}

/** The name each stored texture was uploaded with (by its file id); the detail has it for who may edit the model. */
function storedNames(model: Model | undefined): (textureFileId: string) => string | undefined {
  const textures = [...(model?.mainTexture ? [model.mainTexture] : []), ...(model?.otherTextures ?? [])];
  return (fileId) => textures.find((t) => t.textureFileId === fileId)?.fileName;
}

const statusOf: Record<FileEntry['status'], FileStatus> = {
  invalid: 'blocked',
  uploading: 'uploading',
  checking: 'checking',
  clean: 'clean',
  blocked: 'blocked',
  rejected: 'blocked',
  interrupted: 'unverified',
};

function ModelForm({
  Page,
  basePath,
  events,
  model: opened,
  reloaded = false,
  onCreated,
  reload,
}: RemoteAppProps & {
  model?: Model;
  /** This form started from the version just read by "Načíst aktuální verzi". */
  reloaded?: boolean;
  /** A new model was saved and the form stays: the page then keeps it under the model's edit address. */
  onCreated: (id: string) => void;
  /** Reads the model again; resolves with why it could not be read. */
  reload: () => Promise<unknown>;
}) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const problemText = useProblemText();
  const baseId = useId();
  // #525: the model as the server holds it, as far as this form knows: as opened, then with the edit the server accepted
  // from this form. The version and "changed" are judged against it; the fields stay the teacher's.
  const [model, setModel] = useState(opened);
  const editing = model !== undefined;
  const [name, setName] = useState(opened?.name ?? '');
  const [description, setDescription] = useState(opened?.studentDescription ?? '');
  const [orientation, setOrientation] = useState<ModelOrientation | null>(opened?.orientation ?? null); // PV-14
  // #244: the edited model's files are entries from the start, in their groups, like uploads.
  const initial = useMemo(() => storedEntries(opened?.model, storedAreas(opened), storedNames(opened)), [opened]);
  const uploads = useUploads(undefined, initial, storedMode(opened?.model));
  const { entries, picked } = uploads;
  // The GLB keeps its own texture: every image is an other texture, there is no main one to choose (NIT-1).
  // #262: judged by the current model file, like files.ts buildTree: `additional` set for a GLB means nothing once the
  // GLB is replaced by an OBJ (it has no own texture), so the main texture is chosen again.
  const glbOwn =
    uploads.mode === 'additional' &&
    modelEntry(entries.filter((e) => e.status === 'clean' && e.uploadId && e.check.type))?.check.type === 'glb';
  const mode: GlbTextureMode = uploads.mode === 'additional' && !glbOwn ? 'undecided' : uploads.mode;
  // #241: the texture the teacher chose as the main one; until then the stored main texture or the first image.
  const [mainChoice, setMainChoice] = useState<string | null>(null);
  const mainKey = mainKeyFor(entries, mainChoice, mode);
  const [confirmRemove, setConfirmRemove] = useState<FileEntry | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(highlightTimerRef.current), []);
  const [previewOpen, setPreviewOpen] = useState(false);
  /** #795: opened once, the preview stays on offer while files are added, checked or refused. */
  const [previewSeen, setPreviewSeen] = useState(false);
  const previewHeadingRef = useRef<HTMLHeadingElement>(null);
  const [heldFiles, setHeldFiles] = useState<readonly FileEntry[]>([]);
  const [heldMode, setHeldMode] = useState<GlbTextureMode>('undecided');
  const [saving, setSaving] = useState<Saving>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  /** The edit was taken, but the new files could not be processed. */
  const [filesFailed, setFilesFailed] = useState(false);
  /** A create without an answer: the next save repeats it instead of creating a second model (#646). */
  const createRef = useRef<OpenCreate<ModelInput>>(undefined);
  /** A save without an answer: the next one first reads whether it was stored. */
  const lostRef = useRef<LostSave<Model>>(undefined);
  /**
   * New files sent with saves whose end is not known, the latest last: what was sent, to take over once the server
   * holds one of them. A save without an answer does not forget an earlier one that is still being processed.
   */
  const unsettledRef = useRef<readonly Unsettled[]>([]);
  /** A press that goes on once the form has taken over what the server holds. */
  /** `seen`: the warnings the author knew of when they pressed "Publikovat". */
  const resumeRef = useRef<{ publish: boolean; seen?: readonly string[] }>(undefined);
  /** The model is saved and only publishing it failed (#525), with the error when it happened on this page. */
  /** `edited`: the same press stored the author's changes before its publish failed. */
  const [publishError, setPublishError] = useState<{ error?: unknown; edited?: boolean } | null>(null);
  /** #563: a publish of the author's `version` that had no answer; `known` = the model could be read after it. */
  const [unanswered, setUnanswered] = useState<{ version: number; known: boolean } | null>(null);
  const publishUnknown = unanswered?.known === false;
  /** #563: files were sent and how their processing ended is not known, so the next save sends them again. */
  const [filesUnknown, setFilesUnknown] = useState(false);
  const [askPublish, setAskPublish] = useState(false);
  /** Someone else changed the model: `saved` = after this save's edit. */
  const [conflict, setConflict] = useState<{ saved: boolean } | null>(null);
  const [impact, setImpact] = useState<PendingImpact | null>(null);
  // The button whose press waits for the question about the impact of the new files.
  const [checkingImpact, setCheckingImpact] = useState<false | 'draft' | 'main'>(false);
  const [openedProcessing] = useState(model?.processingState === 'processing');
  // The focus (WCAG 2.4.3): the button a save was started with, and the notices about the current version.
  const barRef = useRef<HTMLDivElement>(null);
  const pressedButtonRef = useRef<'draft' | 'main'>('main');
  const pressedButton = () =>
    barRef.current?.querySelector<HTMLElement>(`[data-save-button="${pressedButtonRef.current}"]`);
  const [returnFocus, setReturnFocus] = useState<{ to: string }>();
  useEffect(() => {
    if (returnFocus) barRef.current?.querySelector<HTMLElement>(`[data-save-button="${returnFocus.to}"]`)?.focus();
  }, [returnFocus]);
  const [loadedNotice, setLoadedNotice] = useState(reloaded);
  const loadedNoticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reloaded) loadedNoticeRef.current?.focus();
  }, [reloaded]);
  const { tree: built, unplaced } = buildTree(entries, mode, mainKey);
  // #795: the preview's files – checked ones only, a replaced one until its successor is checked.
  const shown = previewOf(entries, heldFiles, heldMode, mainChoice, mode);
  if (shown.entries.length !== heldFiles.length || shown.entries.some((e, i) => e !== heldFiles[i]))
    setHeldFiles(shown.entries);
  if (shown.mode !== heldMode) setHeldMode(shown.mode);
  /** The files differ from the stored tree (#244): only then the save replaces files (MOD-008, MOD-019 preview). */
  const filesChanged = editing ? filesUnknown || !sameAsStored(built, model.model) : entries.length > 0;

  const dirtyForm =
    filesChanged ||
    picked.length > 0 ||
    name.trim() !== (model?.name ?? '').trim() ||
    description.trim() !== (model?.studentDescription ?? '').trim() ||
    !sameOrientation(orientation, model?.orientation ?? null);
  const dirty = saving === null && dirtyForm;
  // #525: also a file that is not (yet) part of the tree, so that "everything is saved" is not said about it.
  const allSaved = !dirtyForm && unplaced.length === 0 && entries.every((e) => e.status === 'clean');
  /** What the fields hold now, for a save that ends after the teacher went on typing. */
  const fields = [name, description, orientation, entries, mainChoice, picked];
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  const navigate = useNavigate();
  // #715: the check before a save belongs to it: left during it, the save never goes out.
  const sending = saving !== null || checkingImpact !== false;
  const guard = useLeaveGuard(
    dirty || entries.some((e) => e.status === 'uploading'),
    navigate,
    sending,
    conflict !== null || impact !== null,
  );
  useFailureFocus(saveError ?? publishError, pressedButton, guard.pending !== null);
  const takesLong = useTakesLong(
    // Not while the processing runs: its progress is shown. A publish after it may hang like any other write.
    sending && (!saving?.operation || TERMINAL.has(saving.operation.state)),
  );

  const colorFindings = useAreaColorChecks(entries);
  const { errors, warnings, pending } = formFindings({
    name,
    entries,
    mode,
    hasStoredFiles: initial.length > 0,
    colorFindings,
    mainKey,
    picked,
  });
  const blocked = errors.length > 0 || saving !== null || checkingImpact !== false;
  const checks = (button: 'draft' | 'main') => checkingImpact === button && impact === null;
  const pendingLabel = saving ? t('form.saving') : t('form.impact.checking');
  const draftWaits = saving?.publish === false || checks('draft');
  const mainWaits = saving?.publish === true || checks('main');
  const groupAnchor = (group: string) => `${baseId}-group-${group}`;
  const rowId = (key: string) => `${baseId}-file-${key}`;
  // #443: "Zkusit znovu" of a file gives way to the progress of its new upload (it may take a while), so a press from the
  // keyboard puts the focus at once on the row's "Odebrat", which stays. If the upload breaks off again and the focus is
  // still there, it goes on to the new "Zkusit znovu"; checked or refused, it stays on "Odebrat".
  const retryButtonId = (key: string) => `${baseId}-retry-${key}`;
  const removeButtonId = (key: string) => `${baseId}-remove-${key}`;
  const parkedRef = useRef<string | null>(null);
  useEffect(() => {
    const key = parkedRef.current;
    if (key === null) return;
    const entry = entries.find((e) => e.key === key);
    if (entry?.status === 'uploading' || entry?.status === 'checking') return;
    parkedRef.current = null;
    if (entry?.status === 'interrupted' && document.activeElement === document.getElementById(removeButtonId(key)))
      document.getElementById(retryButtonId(key))?.focus();
  });
  // A removed row takes the focus with it: it goes to the row that followed, after the last one to "Vybrat soubory".
  const filesRef = useRef<HTMLElement>(null);
  const removedRef = useRef<{ next: string | undefined } | null>(null);
  const movedRef = useRef<string | null>(null);
  useEffect(() => {
    const removed = removedRef.current;
    if (!removed) return;
    removedRef.current = null;
    // A removed row did not move.
    movedRef.current = null;
    // The drop zone's button is the first one of the section.
    const target = removed.next
      ? document.getElementById(rowId(removed.next))
      : filesRef.current?.querySelector('button');
    target?.focus();
  });
  // A checked file moves from the list of the picked ones to its group: the keyboard stays with it.
  useEffect(() => {
    const key = movedRef.current;
    if (key === null) return;
    movedRef.current = null;
    (document.getElementById(removeButtonId(key)) ?? filesRef.current?.querySelector('button'))?.focus();
  });
  /**
   * "Přejít na soubor" (#241): the row of the file takes the focus (it is announced) and stays marked for a while,
   * so the eye finds it among the others – the link alone only scrolled to the group.
   */
  const goToFile = (key: string) => {
    const row = document.getElementById(rowId(key));
    if (row) {
      row.scrollIntoView?.({ block: 'center' });
      row.focus({ preventScroll: true });
    }
    setHighlighted(key);
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
  };

  const items: CheckItem[] = [
    ...errors.map((f, i) => checkItem(f, 'error', i)),
    ...warnings.map((f, i) => checkItem(f, 'warning', i)),
  ];
  const model0 = entries.find((e) => e.status === 'clean' && (e.check.type === 'obj' || e.check.type === 'glb'));
  if (model0) {
    const count = entries.filter(
      (e) => e.status === 'clean' && (e.check.type === 'jpeg' || e.check.type === 'png') && !isBackground(e),
    ).length;
    const own = model0.check.embeddedTextures ?? 0;
    items.push({
      id: 'recognised',
      severity: 'ok',
      // A GLB may carry textures of its own; of a stored one the form does not know how many.
      text:
        model0.stored && model0.check.type === 'glb'
          ? t('check.recognisedStored', { count })
          : own > 0
            ? t('check.recognisedOwn', { own, count })
            : t('check.recognised', { type: model0.check.type!.toUpperCase(), count }),
    });
  }
  function checkItem(finding: FormFinding, severity: 'error' | 'warning', index: number): CheckItem {
    return {
      id: `${severity}-${index}-${finding.code}-${finding.fileKey ?? ''}`,
      severity,
      text: checkText(finding),
      ...(finding.fileKey && [...entries, ...picked].some((e) => e.key === finding.fileKey)
        ? {
            link: {
              label: t('check.goToFile'),
              href: `#${rowId(finding.fileKey)}`,
              onPress: () => goToFile(finding.fileKey!),
            },
          }
        : {}),
    };
  }

  /** Why the upload of a file did not get through: said by its row and, the same, by the check. */
  function uploadFailureText(entry: FileEntry): string {
    if (entry.status === 'interrupted' && !isApiError(entry.problem)) return t('file.interrupted');
    if (isApiError(entry.problem) && entry.problem.status === 429) return t('file.rateLimited');
    return problemText(entry.problem);
  }

  function checkText(finding: FormFinding): string {
    const entry = finding.code === 'FILE_INTERRUPTED' ? entries.find((e) => e.key === finding.fileKey) : undefined;
    // The server answered: its reason, not "the upload broke off" (#737).
    return entry && isApiError(entry.problem)
      ? t('check.FILE_FAILED', { file: entry.file.name, reason: uploadFailureText(entry) })
      : findingText(t, finding);
  }

  /** The files to send over the model `held` on the server, naming the pictures the new ones replace. */
  const filesOver = (held: Model['model']) => toApiTree(withReplacements(built!, entries, held));
  /**
   * The stored tree to send over. After a processing whose end is not known it is read, the form's may be old. A form
   * opened while a save was processed (#703) has the raised version and maybe the files from before it, which the
   * version check of a save cannot tell: it is read, and nothing is sent over files the form neither started from nor
   * saved itself, nor before they are known.
   */
  const storedTreeOf = async (held: Model) => {
    if (!openedProcessing)
      return (filesUnknown ? await readModel(held.id!).catch(() => undefined) : undefined)?.model ?? held.model;
    const found = await readModel(held.id!);
    // Without files it is a draft whose first processing failed (it stays 'processing' for good) or still runs, and
    // then the server refuses the send itself.
    if (found.processingState === 'processing' && found.model) throw refused('MODEL_PROCESSING');
    const own = unsettledRef.current.some(({ tree }) => sameStoredFiles(found.model, toStoredTree(tree)));
    if (!own && !sameStoredFiles(found.model, held.model)) throw refused('VERSION_CONFLICT');
    return found.model;
  };

  /**
   * MOD-019 (R63): before a file replacement of an existing model is saved, ask the server what it would break. The
   * preview reads the checked uploads directly, so it answers before anything is processed. An impact (broken
   * questions or links, removed areas, or areas relinked by more than a new texture file – MOD-032, S5) opens the
   * dialog; none saves straight away. A failed preview saves nothing (the teacher retries).
   */
  /**
   * A save or its preview refused because a file it names is not the model's any more (#695). A newer version on the
   * server than `held` is somebody else's change: the conflict, as when a stored file of the form is gone, which only
   * the current version helps with. Else the files are named. False for another refusal.
   */
  async function fileGone(error: unknown, held: Model, tree: ApiFileNode | null) {
    const gone = isApiError(error) ? (error.errors ?? []).filter(isFileGone) : [];
    if (gone.length === 0) return false;
    setCheckingImpact(pressedButtonRef.current);
    let found: Model | undefined;
    let failure: unknown;
    try {
      found = await readModel(held.id!);
    } catch (readError) {
      failure = readError;
    }
    setCheckingImpact(false);
    if (!guard.isOpen()) return false;
    // Without the model it cannot be told what to advise.
    if (!found) {
      setSaveError(failure);
      return true;
    }
    // A save of this form without an answer may have raised the version.
    const own =
      (lostRef.current && isStored(found, lostRef.current)) || (unanswered && publishedAt(found, unanswered.version));
    const ids = tree ? gone.map((e) => uploadAt(tree, e.pointer ?? '')) : [];
    const named = entries.filter((e) => e.uploadId && ids.includes(e.uploadId));
    if (!own && ((found.version ?? 1) > (held.version ?? 1) || named.some((e) => e.stored)))
      setConflict({ saved: false });
    else setSaveError({ code: 'FILE_GONE', files: named.map((e) => e.file.name).join(', ') });
    return true;
  }

  /**
   * A file came or went while this press waited for the server: true, and the press goes on once the form holds what
   * it holds then. A form that was left takes no more files.
   */
  function overtaken(publish: boolean) {
    const [, , , entriesNow, , pickedNow] = fieldsRef.current;
    if (!guard.isOpen() || (entriesNow === entries && pickedNow === picked)) return false;
    resumeRef.current = { publish, seen: warnings.map(warningId) };
    return true;
  }

  async function requestSave(publish: boolean) {
    pressedButtonRef.current = publish ? 'main' : 'draft';
    setAskPublish(false);
    if (editing && unsettledRef.current.length > 0 && (await settle(publish))) return;
    if (overtaken(publish)) return;
    if (!editing || !built || !filesChanged) return save(publish);
    setSaveError(null);
    setCheckingImpact(pressedButtonRef.current);
    let tree: ApiFileNode | null = null;
    try {
      tree = filesOver(await storedTreeOf(model));
      const found = await answerWithin(previewModelImpact(model.id!, { files: tree }));
      // A file picked while the question was out: it is not in the answer, so the press goes on after it.
      if (overtaken(publish)) return;
      // #584: the question cannot be asked once the form was left, so nothing is sent.
      if (!needsDialog(found)) await save(publish);
      else if (guard.isOpen())
        setImpact({ publish, impact: found, promotes: promotesOtherTexture(built, model.model) });
      else toastLeft(t('form.left.notSaved'));
    } catch (error) {
      // #563: a new file sent again while its earlier processing still runs is refused as an unknown upload.
      if (
        filesUnknown &&
        isApiError(error) &&
        error.errors?.some((e) => e.code === 'UPLOAD_UNKNOWN') &&
        (await readModel(model.id!).catch(() => undefined))?.processingState === 'processing'
      )
        setSaveError({ code: 'MODEL_PROCESSING' });
      else if (await fileGone(error, model, tree)) return;
      else if (isApiError(error) && error.code === 'VERSION_CONFLICT' && guard.isOpen()) setConflict({ saved: false });
      // Nothing was sent, so after leaving (#584) it is certain that nothing was saved.
      else if (!guard.isOpen()) toastLeft(t('form.left.notSaved'));
      // Nothing was sent: an unanswered preview does not replace "the result of publishing is not known".
      else if (publishUnknown && isUnanswered(error)) setPublishError({ error });
      else setSaveError(error);
    } finally {
      setCheckingImpact(false);
    }
  }

  /**
   * Reads whether the server holds the files of a save whose end was not known and takes them over. True when this
   * press is done with: it goes on by itself after the next render, or waits because a file left the form.
   */
  async function settle(publish: boolean) {
    setCheckingImpact(pressedButtonRef.current);
    const found = await readModel(model!.id!).catch(() => undefined);
    setCheckingImpact(false);
    if (!found || found.processingState === 'processing' || !guard.isOpen()) return false;
    // Records with the same tree hold the same files: either will do.
    const held = unsettledRef.current.find(({ tree }) => sameStoredFiles(found.model, toStoredTree(tree)));
    if (!held) return false;
    const { sent, tree } = held;
    unsettledRef.current = [];
    setFilesUnknown(false);
    // It is known now.
    setSaveError(null);
    const { model: files, mainTexture, otherTextures } = found;
    setModel((held) => held && { ...held, model: files, mainTexture, otherTextures });
    if (!takeOver(sent, tree)) resumeRef.current = { publish };
    return true;
  }

  /** The entries become what a finished save stored; says so when a file the author sees leaves with it. */
  function takeOver(sent: readonly FileEntry[], tree: ApiFileNode) {
    const { released, removed } = uploads.saved(sent, tree);
    const names = (files: readonly FileEntry[]) => files.map((e) => e.file.name).join(', ');
    const said = [
      ...(released.length > 0 ? [t('form.removedSaved.released', { files: names(released) })] : []),
      ...(removed.length > 0 ? [t('form.removedSaved.removed', { files: names(removed) })] : []),
    ];
    if (said.length > 0)
      showToast({ tone: 'warning', title: t('form.removedSaved.title'), description: said.join(' ') });
    return said.length > 0;
  }

  /** MOD-031 (PV-7): the dialog's preview again with the teacher's manual assignment of removed areas. */
  const recheckImpact = async (areaMapping: AreaMapping[]) =>
    answerWithin(
      previewModelImpact(model!.id!, {
        files: filesOver(await storedTreeOf(model!)),
        ...(areaMapping.length > 0 ? { areaMapping } : {}),
      }),
    );

  const create = (body: ModelInput) =>
    sendCreate(
      (input, key) => createModel(input, { headers: { 'Idempotency-Key': key } }),
      body,
      createRef,
      // #737: a create's answer is its operation.
      getOperation,
    );

  /** #574: the form was left, the model is on the server and its publishing did not end well: only this says so. */
  const warnLeft = (error: unknown) =>
    showToast({
      tone: 'warning',
      // "Publishing failed" only after a refusal; without an answer the publish may have happened.
      title:
        isApiError(error) && error.code === 'VERSION_CONFLICT'
          ? t('form.publishConflict.title')
          : isUnanswered(error)
            ? t('form.saved')
            : t('form.publishFailed.title'),
      description: name.trim(),
    });

  /** #584: the form was left and the save did not end well; nothing on screen shows it any more. */
  const toastLeft = (title: string) => showToast({ tone: 'warning', title, description: name.trim() });
  const warnNotSaved = (error: unknown) =>
    toastLeft(
      isApiError(error) && error.code === 'VERSION_CONFLICT'
        ? t('form.left.saveConflict')
        : isUnanswered(error)
          ? t('form.left.saveUnknown')
          : t('form.left.notSaved'),
    );

  /** #574: a success that arrives after the form was left names the model. */
  const successToast = (title: string) =>
    showToast({ tone: 'success', title, ...(guard.isOpen() ? null : { description: name.trim() }) });

  const queryClient = useQueryClient();
  /** #559: a page not on screen must not show its old copy while it reads again. */
  const dropCopies = (id?: string) => {
    if (id) queryClient.removeQueries({ queryKey: getGetModelQueryKey(id), exact: true, type: 'inactive' });
    queryClient.removeQueries({ queryKey: getListModelsQueryKey(), type: 'inactive' });
  };

  async function save(publish: boolean, areaMapping: AreaMapping[] = []) {
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    dropCopies(model?.id);
    setAskPublish(false);
    setImpact(null);
    setSaveError(null);
    // What was said about reading the current version does not hold after a save.
    setReloadFailed(undefined);
    setLoadedNotice(false);
    setFilesFailed(false);
    setPublishError(null);
    setSaving({ publish });
    // An edit sends the tree only when the files changed (#244): kept stored files are named by their ids (MOD-022).
    let tree = built && (!editing || filesChanged) ? toApiTree(built) : null;
    const studentDescription = description.trim() === '' ? null : description.trim();
    let created: string | null = null;
    /** The server took the edit (and raised the version), however its processing ends. */
    let accepted = false;
    /** How the processing ended, as far as it is known. */
    let processing: string | undefined;
    /** The model is on the server as edited: what fails from here on is only its publishing. */
    let saved = false;
    /** The entries take over what the server holds; called only when the form stays on. */
    let keepStored: (() => void) | undefined;
    /** #563: after a publish without an answer the model turned out to be changed by someone else. */
    let changedByOthers = false;
    let stored = model;
    /** The end of a create's or an edit's processing, as far as the stream tells it. */
    const ended = async (operation: Operation) => {
      setSaving({ publish, operation });
      if (TERMINAL.has(operation.state)) return operation;
      const end = await followOperation(operation.id, {
        onOperation: (next) => setSaving({ publish, operation: next }),
      });
      const last = end.operation ?? operation;
      setSaving({ publish, operation: last });
      return last;
    };
    /**
     * #646: an earlier create had no answer and the form holds other content by now. It is sent again as it was; the
     * model it made is then edited like a stored one.
     */
    const settleCreate = async (first: OpenCreate<ModelInput>) => {
      const operation = await ended((await create(first.body)).created);
      // A failed processing removed the model: there is none to edit.
      if (operation.state === 'failed') return void (createRef.current = undefined);
      if (operation.state !== 'succeeded') throw new ApiError(createUnknown);
      const found = await createdItem(createRef, () => readModel(operation.resource!.id!));
      // Over the version the create made: a later change by someone else is a conflict.
      stored = { ...found, version: 1 };
      tree = built && !sameAsStored(built, found.model) ? filesOver(found.model) : null;
      if (!guard.isOpen()) return;
      setModel(stored);
      onCreated(stored.id!);
      guard.replace(hrefs.edit(basePath, stored.id!), SAME_PAGE_STATE);
      events.emit('content:changed', { kind: 'model', id: stored.id! });
    };
    /**
     * publishModel of `own`, the version the author's content is at. Without an answer (#563) the model is read again:
     * it is returned when the publish is stored, else the publish's failure is thrown.
     */
    const sendPublish = async (modelId: string, own: number): Promise<Model | undefined> => {
      try {
        await answerWithin(publishModel(modelId, { version: own }));
        return undefined;
      } catch (error) {
        if (failureOutcome(error) !== 'unanswered') throw error;
        const found = await readModel(modelId).catch(() => undefined);
        // An edit leaves a published model published: there one version more can be someone else's save.
        const wasPublished = stored?.state === 'published';
        if (found && publishedAt(found, own) && (!wasPublished || found.version === own)) return found;
        // Still at the author's version: not published (yet). Any other version is not of this publish.
        changedByOthers = found !== undefined && found.version !== own;
        // Never for a published model: the read before the next save takes one version more as this publish.
        if (!wasPublished) setUnanswered({ version: own, known: found !== undefined });
        throw error;
      }
    };
    const typed = () => guard.isOpen() && fieldsRef.current.some((value, i) => value !== fields[i]);
    /** The model as this save left it on the server. */
    const asSent = (modelId: string, published: boolean): Model => {
      const sent =
        stored ??
        ({
          id: modelId,
          name: name.trim(),
          studentDescription,
          orientation,
          version: 1,
          state: 'draft',
          model: toStoredTree(tree!),
        } as Model);
      return published && sent.state !== 'published'
        ? { ...sent, state: 'published', version: (sent.version ?? 1) + 1 }
        : sent;
    };
    /** The form stays: what was typed meanwhile is unsaved. A new model takes the address of its edit page. */
    const stay = (held: Model, keepFocus = true) => {
      keepStored?.();
      dropCopies(held.id);
      setModel(held);
      setSaving(null);
      if (!editing) {
        onCreated(held.id!);
        // Without typing and with nothing to read on this page, the shell takes the focus to it as usual.
        guard.replace(hrefs.edit(basePath, held.id!), keepFocus ? SAME_PAGE_STATE : null);
      }
      events.emit('content:changed', { kind: 'model', id: held.id! });
    };
    const done = (modelId: string, published: boolean, found?: Model) => {
      if (!typed()) return finish(modelId, published);
      stay(found ?? asSent(modelId, published));
      showToast({ tone: 'warning', title: published ? t('form.publishedEarlier') : t('form.savedEarlier') });
    };
    /** Whether a stored model holds what this save sends. A failed processing leaves the files as they were. */
    const holds = (found: Model) =>
      found.name === name.trim() &&
      (found.studentDescription ?? null) === studentDescription &&
      sameOrientation(found.orientation ?? null, orientation) &&
      (sameAsStored(built, found.model) || (tree !== null && sameStoredFiles(found.model, stored?.model)));
    /** The model after a save without an answer; nothing can be told while its new files are processed. */
    const readStored = async (modelId: string, over: number, files: boolean) => {
      const found = await readModel(modelId);
      if (files && found.version !== over && found.processingState === 'processing')
        throw new ApiError({ type: 'about:blank', title: 'Processing', status: 409, code: 'MODEL_PROCESSING' });
      return found;
    };
    try {
      // #563: an earlier publish or save without an answer may have been stored (also later than the read after it).
      const lost = lostRef.current;
      if (stored && (unanswered || lost)) {
        let found: Model;
        try {
          found = await readStored(stored.id!, lost?.version ?? 0, lost !== undefined && filesUnknown);
        } catch (error) {
          // Nothing was sent, so this is not "could not be saved": the result of the publish is still not known.
          setSaving(null);
          if (!unanswered) {
            if (!guard.isOpen()) toastLeft(t('form.left.notSaved'));
            else setSaveError(error);
            return;
          }
          setUnanswered({ version: unanswered.version, known: false });
          setPublishError({ error });
          if (!guard.isOpen()) {
            if (dirtyForm) toastLeft(t('form.left.notSaved'));
            else if (publish) warnLeft(undefined); // the read failed: nothing refused
          }
          return;
        }
        if (lost && isStored(found, lost)) {
          stored = found;
          setModel(stored);
        } else if (unanswered && publishedAt(found, unanswered.version)) {
          stored = { ...stored, state: found.state, version: found.version };
          setModel(stored);
        }
        setUnanswered(null);
      }
      const input = { name: name.trim(), studentDescription, orientation, files: tree! };
      const open = createRef.current;
      if (!stored && open && !sameContent(open.body, input)) await settleCreate(open);
      // Publishing an unchanged draft (e.g. after a failed publish) is only the publish: nothing to save first.
      if (editing && publish && !dirtyForm) {
        saved = stored!.state !== 'published';
        const found = await sendPublish(stored!.id!, stored!.version ?? 1);
        done(stored!.id!, true, found);
        return;
      }
      // The version of the author's content (#564): a created model starts at 1, updateModel adds exactly one and the
      // processing none. Publishing it meets VERSION_CONFLICT after any other change.
      const version = stored ? (stored.version ?? 1) + 1 : 1;
      if (stored && tree) tree = filesOver(await storedTreeOf(stored));
      const record = stored && tree ? { sent: entries, tree } : undefined;
      if (record) unsettledRef.current = [...unsettledRef.current, record];
      const send = () =>
        updateModel(
          stored!.id!,
          {
            name: name.trim(),
            studentDescription,
            orientation,
            version: stored!.version ?? 1,
            ...(tree ? { files: tree } : {}),
            // MOD-031: the dialog's assignment of removed areas, only with the files it was made for.
            ...(tree && areaMapping.length > 0 ? { areaMapping } : {}),
          },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        ).catch((error: unknown) => {
          // A refused save stored nothing: what earlier ones left to look for stays.
          if (!isUnanswered(error)) unsettledRef.current = unsettledRef.current.filter((held) => held !== record);
          throw error;
        });
      /** #583: an edit without an answer that turned out to be stored counts as the finished operation. */
      const edit = async (modelId: string, over: number): Promise<Operation> => {
        const sent = { version: over, state: stored!.state, holds };
        const read = () => readStored(modelId, over, tree !== null);
        const result = await sendSave<Model, Operation>(send, read, sent, lostRef);
        if (!('processingState' in result)) return result;
        const state = sameAsStored(built, result.model) ? 'succeeded' : 'failed';
        return { state, resource: { id: modelId } } as Operation;
      };
      let operation = stored ? await edit(stored.id!, stored.version ?? 1) : (await create(input)).created;
      processing = operation.state;
      if (stored) {
        accepted = true;
        // #563: the form goes on from the raised version whatever happens next; the files change only when processed.
        stored = { ...stored, name: name.trim(), studentDescription, orientation, version };
        setModel(stored);
        if (tree) setFilesUnknown(true);
      }
      operation = await ended(operation);
      processing = operation.state;
      // #646: an unchanged repeat of a create without an answer: the model it made may have been deleted since.
      if (!stored && open && operation.state === 'succeeded') {
        const id = operation.resource!.id!;
        await createdItem(createRef, () => readModel(id));
      }
      // #524: the key lasts until the create's outcome is known, not only until it is accepted: after a failed
      // processing the same key would be answered with the failed operation.
      if (!stored && TERMINAL.has(operation.state)) createRef.current = undefined;
      if (TERMINAL.has(operation.state)) unsettledRef.current = [];
      // A failed processing leaves the files as they were before this save.
      if (operation.state === 'failed') setFilesUnknown(filesUnknown);
      if (operation.state !== 'succeeded') throw operation.error ?? new Error('model-processing did not succeed');
      const sentTree = tree;
      if (sentTree) keepStored = () => void takeOver(entries, sentTree);
      const modelId = operation.resource?.id ?? stored?.id ?? '';
      if (!stored) created = modelId;
      else {
        saved = true;
        // A later save names the sent files as stored ones and sends them again only when they change once more.
        if (tree) {
          stored = { ...stored, model: toStoredTree(tree) };
          setModel(stored);
          setFilesUnknown(false);
        }
      }
      // A published model stays published after an update: nothing more to do.
      if (publish && stored?.state !== 'published') {
        const found = await sendPublish(modelId, version);
        if (found) return done(modelId, true, found);
      }
      done(modelId, publish);
    } catch (error) {
      setSaving(null);
      // The model of an earlier create is gone, and with it the use of these uploads: the browser still has the files.
      if (isApiError(error) && error.code === 'CREATE_STALE' && guard.isOpen()) uploads.sendAgain();
      // The files of a save without an answer are sent again, and may be processing until then.
      if (tree && lostRef.current) setFilesUnknown(true);
      setFilesFailed(accepted && processing === 'failed');
      if (!guard.isOpen()) {
        // The model is on the server, or only its publishing was asked for: the message is about publishing.
        if (created !== null || saved || (publish && !dirtyForm && model?.state !== 'published')) warnLeft(error);
        // Publishing alone of an already published model: there was nothing to save.
        else if (publish && !dirtyForm) return;
        // #584: the edit was taken, so the details are saved; the new files are another matter.
        else if (accepted)
          toastLeft(processing === 'failed' ? t('form.left.filesFailed') : t('form.left.filesUnknown'));
        // A new model whose processing failed is removed again; while it runs, nothing is known.
        else if (processing === 'failed') toastLeft(t('form.left.notSaved'));
        else if (processing !== undefined) toastLeft(t('form.left.saveUnknown'));
        else warnNotSaved(error);
      }
      const changed = changedByOthers || (isApiError(error) && error.code === 'VERSION_CONFLICT');
      if (created !== null) {
        // The model exists (a draft holding the uploads): the form goes on from it, so that a second "Publikovat" only
        // publishes and never creates it again (MAJOR 4).
        events.emit('content:changed', { kind: 'model', id: created });
        if (!guard.isOpen()) return;
        const late = typed();
        stay(asSent(created, false), late || changed);
        if (late) showToast({ tone: 'warning', title: t('form.savedEarlier') });
        if (changed) setConflict({ saved: true });
        else {
          setPublishError({ error, edited: true });
          void readPublishTarget(created, 1);
        }
      } else {
        if (accepted || saved) events.emit('content:changed', { kind: 'model', id: stored!.id! });
        if (guard.isOpen()) keepStored?.();
        if (changed) setConflict({ saved: accepted });
        else if (saved) {
          setPublishError({ error, edited: accepted });
          if (accepted && guard.isOpen()) void readPublishTarget(stored!.id!, stored!.version!);
        } else if (!stored || !(await fileGone(error, stored, tree))) setSaveError(error);
      }
    }
  }

  /**
   * After a failed publish of a saved model the form stays: the server's copy has the textures and areas of the new
   * files. Not awaited, and taken only while the form is still at that version; without it the form keeps what it sent.
   * A publish of `own` that turns out to be stored after all is taken, and nothing is said about a failure.
   */
  async function readPublishTarget(modelId: string, own: number) {
    const current = await readModel(modelId).catch(() => undefined);
    if (!current) return;
    const published = publishedAt(current, own) && model?.state !== 'published';
    setModel((held) => (published || held?.version === current.version ? current : held));
    if (!published) return;
    setUnanswered(null);
    setPublishError(null);
  }

  function finish(modelId: string, published: boolean) {
    dropCopies(modelId);
    events.emit('content:changed', { kind: 'model', id: modelId });
    successToast(published ? t('form.savedPublished') : editing ? t('form.saved') : t('form.created'));
    guard.release(hrefs.detail(basePath, modelId));
  }

  // ---- the current version (#590, #638) ----
  /** "Zůstat", the close button or Escape: back to the button whose save met the conflict. */
  const dismissConflict = () => {
    setConflict(null);
    setReturnFocus({ to: pressedButtonRef.current });
  };

  // A version read starts another form; until then this one keeps its text and asks before leaving.
  const [reloadFailed, setReloadFailed] = useState<{ error: unknown }>();
  const [reloading, setReloading] = useState(false);
  async function loadCurrent() {
    setConflict(null);
    setReloading(true);
    const error = await reload();
    setReloading(false);
    setReloadFailed(error ? { error } : undefined);
  }

  const goneFiles = (saveError as { files?: string } | null)?.files;
  const saveCode = isApiError(saveError) ? saveError.code : '';
  const saveUnknown = saveCode === 'SAVE_UNKNOWN';
  /** The title says no more than the text: a create without a known result may have been stored too. */
  const resultUnknown = saveUnknown || saveCode === 'CREATE_UNKNOWN';
  const createProblem =
    saveCode === 'CREATE_UNKNOWN'
      ? t('form.createUnknown.text')
      : saveCode === 'CREATE_STALE'
        ? t('form.createStale.text')
        : undefined;
  const tryPublish = () => (warnings.length > 0 ? setAskPublish(true) : void requestSave(true));
  const totalSize = [...entries, ...picked].reduce((sum, e) => sum + e.file.size, 0);
  // #241: a preview is offered once every file passed the checks and the tree has no error; then it stays (#795) as
  // long as there is a checked model to show.
  const previewReady = built !== null && errors.length === 0 && pending === 0;
  const previewAvailable =
    previewReady || (previewSeen && buildTree(heldFiles, shown.mode, shown.mainKey).tree !== null);
  const groups = {
    model: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'obj' || e.check.type === 'glb')),
    textures: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'jpeg' || e.check.type === 'png')),

    areas: entries.filter((e) => e.status !== 'invalid' && e.check.type === 'csv'),
    invalid: entries.filter((e) => e.status === 'invalid'),
  };
  const choosable = groups.textures.filter((e) => !isBackground(e));
  const removeFile = (key: string) => {
    const shown = [...picked, ...groups.model, ...groups.textures, ...groups.areas, ...groups.invalid];
    removedRef.current = { next: shown[shown.findIndex((e) => e.key === key) + 1]?.key };
    uploads.remove(key);
  };
  /** Removing the model file the model could be saved with asks first (there is one, FILE-013). */
  const removeAsked = (entry: FileEntry) => (isUsableModel(entry) ? setConfirmRemove(entry) : removeFile(entry.key));
  const sizeText = (bytes: number) =>
    bytes >= MB
      ? t('form.sizeMb', { size: format.number(bytes / MB, { maximumFractionDigits: 1 }) })
      : t('form.sizeKb', { size: format.number(Math.max(1, Math.round(bytes / 1024))) });

  const row = (entry: FileEntry, detail?: ReactNode) => {
    const statusLabel = {
      invalid: t('file.status.invalid'),
      uploading: t('file.status.uploading', { percent: entry.progress }),
      checking: entry.delayed ? t('file.status.delayed') : t('file.status.checking'),
      clean: t('file.status.clean'),
      blocked: t('file.status.blocked'),
      rejected: t('file.status.rejected'),
      interrupted: t('file.status.interrupted'),
    }[entry.status];
    const reason = entry.status === 'rejected' ? serverReason(entry.problem) : undefined;
    const error = reason
      ? findingText(t, { code: reason, severity: 'error', fileName: entry.file.name })
      : entry.status === 'invalid'
        ? entry.check.errors.map((f) => findingText(t, { ...f, fileName: entry.file.name })).join(' ')
        : entry.status === 'blocked' || entry.status === 'rejected' || entry.status === 'interrupted'
          ? uploadFailureText(entry)
          : undefined;
    const meta = [
      entry.stored ? t('file.stored') : null,
      isBackground(entry) ? t('file.background') : null,
      entry.key === mainKey ? t('file.isMain') : null,
      entry.check.areas !== undefined ? t('file.areas', { count: entry.check.areas }) : null,
      ...entry.check.warnings.map((w) => findingText(t, { ...w, fileName: entry.file.name })),
    ].filter(Boolean);
    return (
      <FileRow
        key={entry.key}
        id={rowId(entry.key)}
        highlighted={highlighted === entry.key}
        name={entry.file.name}
        typeLabel={(entry.check.type ?? entry.file.name.split('.').pop() ?? '?').toUpperCase()}
        size={entry.stored && entry.file.size === 0 ? '' : sizeText(entry.file.size)}
        status={entry.stored ? 'ready' : statusOf[entry.status]}
        statusLabel={entry.stored ? t('file.stored') : statusLabel}
        {...(meta.length ? { meta: meta.join(' · ') } : {})}
        {...(entry.status === 'uploading'
          ? {
              progress: {
                label: t('file.progress', { name: entry.file.name }),
                value: entry.progress,
                announcement: (percent) => t('file.progressAnnounce', { name: entry.file.name, percent }),
              },
            }
          : {})}
        {...(detail ? { detail } : {})}
        {...(error ? { error } : {})}
        actions={
          <>
            {entry.status === 'interrupted' ? (
              <Button
                variant="secondary"
                id={retryButtonId(entry.key)}
                onPress={(event) => {
                  if (event.target === document.activeElement) {
                    document.getElementById(removeButtonId(entry.key))?.focus();
                    parkedRef.current = entry.key;
                  }
                  uploads.retry(entry.key);
                }}
              >
                {t('file.retry')}
                <span className={styles.visuallyHidden}> {entry.file.name}</span>
              </Button>
            ) : null}
            <Button variant="quiet" id={removeButtonId(entry.key)} onPress={() => removeAsked(entry)}>
              {t('file.remove')}
              <span className={styles.visuallyHidden}> {entry.file.name}</span>
            </Button>
          </>
        }
      />
    );
  };

  const cancel = () => guard.go(editing ? hrefs.detail(basePath, model.id!) : hrefs.list(basePath));
  const title = editing ? t('edit.titleOf', { name: model.name ?? t('common.unnamed') }) : t('create.title');
  const processing = saving?.operation?.progress;
  const leaveQuestion = sending
    ? {
        title: t('common:save.leave.title'),
        text: t('common:save.leave.text'),
        leaveLabel: t('common:save.leave.leave'),
      }
    : {
        title: t('form.leave.title'),
        text: pending > 0 ? t('form.leave.uploading', { count: pending }) : t('form.leave.text'),
        leaveLabel: t('form.leave.leave'),
      };

  // The render after the take-over: the press goes on with the form as it is now.
  useEffect(() => {
    const resume = resumeRef.current;
    // A file that is still being checked or uploaded is waited for.
    if (!resume || pending > 0 || checkingImpact) return;
    resumeRef.current = undefined;
    // The author may have changed something while the server was read; a refused file is where the keyboard goes.
    if (blocked) {
      const refusedKey = errors.find((e) => e.fileKey)?.fileKey;
      if (refusedKey) document.getElementById(rowId(refusedKey))?.focus();
    } else if (resume.publish && resume.seen && warnings.some((w) => !resume.seen!.includes(warningId(w))))
      tryPublish();
    else void requestSave(resume.publish);
  });
  return (
    <Page title={title}>
      <nav aria-label={t('detail.breadcrumb')} className={styles.crumbs}>
        <Link to={hrefs.list(basePath)}>{t('page.title')}</Link>
      </nav>

      {saving?.operation ? (
        <Progress
          label={t('form.processing')}
          value={processing?.percent ?? 0}
          showLabel
          announcement={(percent) => t('form.processingAnnounce', { percent })}
        />
      ) : null}
      {/* Not next to "could not be saved": the two titles would contradict each other. */}
      {publishError && !saveError && model?.state !== 'published' ? (
        <div ref={revealNotice}>
          {isApiError(publishError.error) && publishError.error.status === 403 ? (
            // #657: the model changed owners meanwhile: nothing about a draft or another try.
            <Notification tone="danger" title={t('form.forbidden.title')}>
              <p>{problemText(publishError.error)}</p>
              {publishError.edited ? <p>{t('form.forbidden.saved')}</p> : null}
            </Notification>
          ) : (
            <Notification
              tone="warning"
              title={publishUnknown ? t('form.publishUnknown.title') : t('form.publishFailed.title')}
            >
              {publishError.error ? <p>{problemText(publishError.error)}</p> : null}
              {allSaved ? (publishUnknown ? t('form.publishUnknown.text') : t('form.publishFailed.text')) : null}
            </Notification>
          )}
        </div>
      ) : null}
      {reloadFailed ? (
        <ReloadFailed failure={reloadFailed} isPending={reloading} onRetry={() => void loadCurrent()} />
      ) : loadedNotice ? (
        <div ref={loadedNoticeRef} tabIndex={-1}>
          {/* Focused instead of announced: read once. */}
          <Notification tone="info" live="off" title={t('form.reloaded.title')}>
            {t('form.reloaded.text')}
          </Notification>
        </div>
      ) : null}
      {saveError ? (
        <div ref={revealNotice}>
          <Notification
            tone="danger"
            title={
              resultUnknown
                ? t('form.left.saveUnknown')
                : filesFailed
                  ? t('form.left.filesFailed')
                  : t('form.saveFailed')
            }
          >
            {createProblem
              ? createProblem
              : goneFiles !== undefined
                ? goneFiles
                  ? t('form.fileGone.text', { files: goneFiles })
                  : t('form.fileGone.unnamed')
                : saveUnknown
                  ? isServerFault(saveError)
                    ? t('common:saveServerFault')
                    : t('form.saveUnknown.text')
                  : isApiError(saveError) && saveError.code === 'NOT_SAVED'
                    ? t('form.notSaved.text')
                    : problemText(saveError)}
          </Notification>
        </div>
      ) : null}

      <CheckPanel
        title={t('check.title')}
        subtitle={t('check.subtitle')}
        items={items}
        summary={({ errors: e, warnings: w }) => t('form.checkSummary', { errors: e, warnings: w })}
        severityLabels={{ error: t('check.error'), warning: t('check.warning'), ok: t('check.ok') }}
        hint={errors.length > 0 ? t('check.hintErrors') : t('check.hintWarnings')}
      />

      <section aria-labelledby={`${baseId}-basics`} className={styles.panel}>
        <h2 id={`${baseId}-basics`} className={styles.h2}>
          {t('form.basics')}
        </h2>
        <TextField label={t('form.name')} value={name} onChange={setName} isRequired maxLength={200} />
        <div className={styles.field}>
          <label htmlFor={`${baseId}-description`} className={styles.label}>
            {t('form.description')}
          </label>
          <textarea
            id={`${baseId}-description`}
            className={styles.textarea}
            value={description}
            maxLength={2000}
            rows={4}
            aria-describedby={`${baseId}-description-hint`}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
          <p id={`${baseId}-description-hint`} className={styles.hint}>
            {t('form.descriptionHint')}
          </p>
        </div>
        <OrientationField value={orientation} onChange={setOrientation} />
      </section>

      <section ref={filesRef} aria-labelledby={`${baseId}-files`} className={styles.panel}>
        <h2 id={`${baseId}-files`} className={styles.h2}>
          {t('form.filesTitle')}
        </h2>
        {editing && initial.length > 0 ? <p className={styles.hint}>{t('form.editFilesHint')}</p> : null}
        <DropZone
          title={t('form.drop.title')}
          description={t('form.drop.text')}
          buttonLabel={t('form.drop.button')}
          accept=".obj,.glb,.jpg,.jpeg,.png,.csv"
          onFiles={uploads.add}
        />
        <div className={styles.groups}>
          {/* There from the start, so that a row added to it is said. */}
          <div className={picked.length > 0 ? undefined : styles.noPicked}>
            <FileList {...(picked.length > 0 ? { label: t('form.picked') } : null)}>
              {picked.map(({ key, file }) => (
                <KeepsFocus key={key} rowId={rowId(key)} onLeft={() => (movedRef.current = key)}>
                  <FileRow
                    id={rowId(key)}
                    highlighted={highlighted === key}
                    name={file.name}
                    typeLabel={(file.name.split('.').pop() ?? '?').toUpperCase()}
                    size={sizeText(file.size)}
                    status="checking"
                    statusLabel={t('file.status.checking')}
                    actions={
                      <Button variant="quiet" id={removeButtonId(key)} onPress={() => removeFile(key)}>
                        {t('file.remove')}
                        <span className={styles.visuallyHidden}> {file.name}</span>
                      </Button>
                    }
                  />
                </KeepsFocus>
              ))}
            </FileList>
          </div>
          <FileGroup
            id={groupAnchor('model')}
            title={t('form.group.model')}
            hint={t('form.group.modelHint')}
            status={
              groups.model.some((e) => e.status === 'clean')
                ? { tone: 'ok', label: t('form.group.done') }
                : { tone: 'todo', label: t('form.group.missing') }
            }
          >
            <FileList label={t('form.group.model')}>{groups.model.map((e) => row(e))}</FileList>
          </FileGroup>
          <FileGroup id={groupAnchor('textures')} title={t('form.group.textures')} hint={t('form.group.texturesHint')}>
            <FileList label={t('form.group.textures')}>
              {groups.textures.map((e) =>
                isBackground(e)
                  ? // NIT-3: a stored background image (API-only role) is kept as it is – no name, no main choice.
                    row(e)
                  : row(
                      e,
                      <div className={styles.textureDetail}>
                        <TextField
                          label={t('file.textureName', { name: e.file.name })}
                          value={e.label}
                          onChange={(value) => uploads.setLabel(e.key, value)}
                          maxLength={200}
                        />
                        {!glbOwn && choosable.length > 1 ? (
                          <label className={styles.mainChoice}>
                            <input
                              type="radio"
                              name={`${baseId}-main`}
                              checked={e.key === mainKey}
                              disabled={e.status !== 'clean'}
                              onChange={() => setMainChoice(e.key)}
                            />
                            <span>{t('file.mainChoice')}</span>{' '}
                            <span className={styles.visuallyHidden}>{e.file.name}</span>
                          </label>
                        ) : null}
                      </div>,
                    ),
              )}
            </FileList>
          </FileGroup>
          <FileGroup id={groupAnchor('areas')} title={t('form.group.areas')} hint={t('form.group.areasHint')}>
            <FileList label={t('form.group.areas')}>{groups.areas.map((e) => row(e))}</FileList>
          </FileGroup>
          {groups.invalid.length > 0 ? (
            <FileGroup
              id={groupAnchor('invalid')}
              title={t('form.group.invalid')}
              hint={t('form.group.invalidHint')}
              invalid
            >
              <FileList label={t('form.group.invalid')}>{groups.invalid.map((e) => row(e))}</FileList>
            </FileGroup>
          ) : null}
        </div>
      </section>

      <section aria-labelledby={`${baseId}-preview`} className={styles.panel}>
        <h2 id={`${baseId}-preview`} ref={previewHeadingRef} tabIndex={-1} className={styles.h2}>
          {t('form.preview.title')}
        </h2>
        {previewAvailable ? (
          <KeepFocus fallbackRef={previewHeadingRef}>
            <Button
              variant="secondary"
              aria-expanded={previewOpen}
              onPress={() => {
                setPreviewSeen(true);
                setPreviewOpen((v) => !v);
              }}
            >
              {previewOpen ? t('form.preview.hide') : t('form.preview.show')}
            </Button>
            {previewOpen ? (
              <LazySection fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
                <FormPreview
                  // The kept array, not this render's: the preview reads its files again only when they change.
                  entries={heldFiles}
                  mode={shown.mode}
                  mainKey={shown.mainKey}
                  model={model}
                  name={name}
                  orientation={orientation}
                />
              </LazySection>
            ) : null}
          </KeepFocus>
        ) : (
          <p className={styles.hint}>{t('form.preview.notYet')}</p>
        )}
      </section>

      <SaveBar
        ref={barRef}
        label={t('form.bar')}
        status={
          <>
            <StatusBadge
              tone={model?.state === 'published' ? 'success' : 'neutral'}
              label={
                model?.state === 'published'
                  ? t('state.published')
                  : publishUnknown
                    ? t('state.unknown')
                    : t('state.draft')
              }
            />
            <span className={errors.length ? styles.barErrors : warnings.length ? styles.barWarnings : undefined}>
              {t('form.checkSummary', { errors: errors.length, warnings: warnings.length })}
            </span>
          </>
        }
        summary={
          <>
            <span>{t('form.files', { count: entries.length + picked.length, size: sizeText(totalSize) })}</span>
            {pending > 0 ? <span>{t('form.checking', { count: pending })}</span> : null}
          </>
        }
        // The slow save is said here: in sight from wherever "Uložit" was pressed (#764).
        notices={
          takesLong ? (
            <Notification tone="warning" title={t('common:save.slow.title')}>
              <p>{t('common:save.slow.text')}</p>
            </Notification>
          ) : null
        }
        hint={
          <p id={`${baseId}-blocked`} className={styles.barHint}>
            {pending > 0 ? t('form.publishAfterCheck') : errors.length > 0 ? t('form.fixErrors') : ''}
          </p>
        }
        more={[
          {
            id: 'cancel',
            label: t('common.cancel'),
            onAction: cancel,
            control: (
              <Button variant="quiet" onPress={cancel}>
                {t('common.cancel')}
              </Button>
            ),
          },
        ]}
      >
        <Button
          variant="secondary"
          data-save-button="draft"
          // #764: a disabled button loses the focus to <body>; the pending one takes no press as it is.
          isDisabled={blocked && !draftWaits}
          isPending={draftWaits}
          pendingLabel={pendingLabel}
          onPress={() => void requestSave(false)}
          aria-describedby={`${baseId}-blocked`}
        >
          {editing ? t('form.save') : t('form.saveDraft')}
        </Button>
        <Button
          data-save-button="main"
          isDisabled={blocked && !mainWaits}
          isPending={mainWaits}
          pendingLabel={pendingLabel}
          onPress={tryPublish}
          aria-describedby={`${baseId}-blocked`}
        >
          {t('form.publish')}
        </Button>
      </SaveBar>

      <ConflictDialog pending={uploads.conflict} sizeText={sizeText} />

      <LazyDialog
        isOpen={confirmRemove !== null}
        onOpenChange={(open) => !open && setConfirmRemove(null)}
        role="alertdialog"
        title={t('file.removeModel.title', { name: confirmRemove?.file.name ?? '' })}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('file.removeModel.keep')}
            </Button>
            <Button
              onPress={() => {
                if (confirmRemove) removeFile(confirmRemove.key);
                setConfirmRemove(null);
              }}
            >
              {t('file.removeModel.remove')}
            </Button>
          </>
        )}
      >
        <p>{t('file.removeModel.text')}</p>
      </LazyDialog>

      <LazyDialog
        isOpen={askPublish}
        onOpenChange={(open) => !open && setAskPublish(false)}
        role="alertdialog"
        title={t('form.warningsDialog.title')}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('form.warningsDialog.back')}
            </Button>
            <Button
              variant="quiet"
              onPress={() => {
                void requestSave(false);
                // #764: the dialog would give the focus back to "Publikovat", which the save disables.
                setReturnFocus({ to: 'draft' });
              }}
            >
              {editing ? t('form.save') : t('form.saveDraft')}
            </Button>
            <Button onPress={() => void requestSave(true)}>{t('form.warningsDialog.publish')}</Button>
          </>
        )}
      >
        <p>{t('form.warningsDialog.text', { count: warnings.length })}</p>
        <ul>
          {warnings.map((w) => (
            <li key={`${w.code}-${w.fileKey ?? ''}-${JSON.stringify(w.params ?? {})}`}>{findingText(t, w)}</li>
          ))}
        </ul>
        <p>{t('form.warningsDialog.later')}</p>
      </LazyDialog>

      <ImpactDialog
        pending={impact}
        model={model}
        recheck={recheckImpact}
        onBack={() => {
          setImpact(null);
          // To the button whose press asked: pressed in the dialog of warnings, it did not have the focus.
          setReturnFocus({ to: pressedButtonRef.current });
        }}
        onSave={(publish, areaMapping) => void save(publish, areaMapping)}
      />

      <LazyDialog
        question={{
          ...leaveQuestion,
          stayLabel: t('form.leave.stay'),
          onLeave: guard.leave,
        }}
        isOpen={guard.pending !== null}
        onOpenChange={(open) => !open && guard.stay()}
        role="alertdialog"
        title={leaveQuestion.title}
        closeLabel={t('common.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={guard.leave}>
              {leaveQuestion.leaveLabel}
            </Button>
            <Button onPress={guard.stay}>{t('form.leave.stay')}</Button>
          </>
        )}
      >
        <p>{leaveQuestion.text}</p>
      </LazyDialog>

      <LazyDialog
        isOpen={conflict !== null}
        onOpenChange={(open) => !open && dismissConflict()}
        role="alertdialog"
        title={t('conflict.title')}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('conflict.back')}
            </Button>
            <Button onPress={() => void loadCurrent()}>{t('conflict.reload')}</Button>
          </>
        )}
      >
        <p>
          {conflict?.saved
            ? t('conflict.savedText', { name: model?.name ?? '' })
            : t('conflict.text', { name: model?.name ?? '' })}
        </p>
        {dirty ? <p>{t('conflict.lostText')}</p> : null}
      </LazyDialog>
    </Page>
  );
}

/**
 * #590: the current version could not be read. The notice takes the focus, again after each failed "Zkusit znovu",
 * whose button stays and keeps the focus while pending (#638).
 */
function ReloadFailed({
  failure,
  isPending,
  onRetry,
}: {
  failure: { error: unknown };
  isPending: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [failure]);
  return (
    <div ref={ref} tabIndex={-1}>
      <Notification
        tone="danger"
        live="off"
        title={t('detail.error')}
        action={
          <Button variant="secondary" isPending={isPending} pendingLabel={t('detail.loading')} onPress={onRetry}>
            {t('common.retry')}
          </Button>
        }
      >
        {problemText(failure.error)}
      </Notification>
    </div>
  );
}

/** Says when the row `rowId` is taken away with the focus in it. */
function KeepsFocus({ rowId, onLeft, children }: { rowId: string; onLeft: () => void; children: ReactNode }) {
  const latestRef = useRef({ rowId, onLeft });
  useLayoutEffect(() => {
    latestRef.current = { rowId, onLeft };
  });
  useLayoutEffect(
    () => () => {
      // Runs before the row leaves the page.
      if (document.getElementById(latestRef.current.rowId)?.contains(document.activeElement))
        latestRef.current.onLeft();
    },
    [],
  );
  return children;
}

const warningId = ({ code, fileKey }: FormFinding) => `${code} ${fileKey ?? ''}`;

/** A model file the model could be saved with: not one the form or the server refused. */
const isUsableModel = ({ check, status }: FileEntry) =>
  (check.type === 'obj' || check.type === 'glb') && !['invalid', 'blocked', 'rejected'].includes(status);

/** The dialogs of board MStavy2 "Soubory při nahrávání": second model / same name, and a GLB with its own textures. */
function ConflictDialog({ pending, sizeText }: { pending: PendingConflict | null; sizeText: (n: number) => string }) {
  const { t } = useTranslation('models');
  if (!pending) return null;
  const { conflict, fileName, answer } = pending;
  if (conflict.kind === 'glb-textures')
    return (
      <LazyDialog
        isOpen
        onOpenChange={(open) => !open && answer('replace')}
        title={t('conflict.glb.title')}
        closeLabel={t('common.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => answer('additional')}>
              {t('conflict.glb.additional')}
            </Button>
            <Button onPress={() => answer('replace')}>{t('conflict.glb.replace')}</Button>
          </>
        )}
      >
        <p>{t('conflict.glb.text', { model: conflict.model.file.name, count: conflict.embedded, file: fileName })}</p>
      </LazyDialog>
    );
  const existing = conflict.existing.file;
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => !open && answer('keep')}
      title={
        conflict.kind === 'second-model'
          ? t('conflict.model.title', { name: existing.name })
          : t('conflict.duplicate.title', { name: existing.name })
      }
      closeLabel={t('common.close')}
      actions={() => (
        <>
          <Button variant="secondary" onPress={() => answer('keep')}>
            {t('conflict.keep')}
          </Button>
          <Button onPress={() => answer('replace')}>{t('conflict.replace')}</Button>
        </>
      )}
    >
      <p>
        {conflict.kind === 'second-model'
          ? t('conflict.model.text', { existing: existing.name, existingSize: sizeText(existing.size), file: fileName })
          : t('conflict.duplicate.text', { existing: existing.name, file: fileName })}
      </p>
    </LazyDialog>
  );
}
