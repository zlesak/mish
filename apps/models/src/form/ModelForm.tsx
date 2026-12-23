import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useIdempotencyKey } from '@mish/api-client/idempotency';
import { editorQuery, editorQueryKey, followOperation, isApiError, isUnanswered } from '@mish/api-client';
import {
  createModel,
  getGetModelQueryKey,
  getModel,
  previewModelImpact,
  publishModel,
  updateModel,
  useGetModel,
  type AreaMapping,
  type Model,
  type ModelOrientation,
} from '@mish/api-client/models';
import type { Operation } from '@mish/api-client/operations';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { DropZone, FileGroup } from '@mish/ui/drop-zone';
import { FileList, FileRow, type FileStatus } from '@mish/ui/file-list';
import { Notification, usePageRetryFocus, LazySection, lazyRetry, LazyDialog } from '@mish/ui/notification';
import { Progress } from '@mish/ui/progress';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { useAreaColorChecks } from './areaColors';
import { parseAreasCsv } from '@mish/model-files';
import {
  buildTree,
  formFindings,
  isBackground,
  mainKeyFor,
  modelEntry,
  sameAsStored,
  storedEntries,
  storedMode,
  toApiTree,
  toStoredTree,
  type FileEntry,
  type FormFinding,
  type GlbTextureMode,
} from './files';
import { findingText } from './findingText';
import { needsDialog, promotesOtherTexture } from './impact';
import { ImpactDialog, type PendingImpact } from './ImpactDialog';
import { OrientationField, sameOrientation } from './OrientationField';
import { useUploads, type PendingConflict } from './useUploads';
import styles from './ModelForm.module.css';

const MB = 1024 * 1024;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

type Saving = null | { publish: boolean; operation?: Operation };

/** Published by a publish of `version` (which adds one), or already published at that version. */
const publishedAt = (model: Model, version: number) =>
  model.state === 'published' && (model.version === version || model.version === version + 1);

/** `/models/new` (teacher, guarded in App): upload a new model (#23, #44, #86, boards MNahrani, MAntivir, MStavy2). */
export function ModelCreatePage(props: RemoteAppProps) {
  return <ModelForm {...props} />;
}

/** `/models/:modelId/edit` (teacher, guarded in App; only the owner or an admin may save, D1). */
export function ModelEditPage(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  const { Page, NotFound, basePath } = props;
  const viewer = useViewer();
  const problemText = useProblemText();
  const modelId = useParams().modelId ?? '';
  const query = useGetModel(modelId, { query: editorQuery(editorQueryKey(getGetModelQueryKey(modelId))) });
  const model = query.data;
  // #443: after a pressed "Zkusit znovu" the keyboard goes to the page's h1, or back to the button when it fails again.
  const retryFocus = usePageRetryFocus(model !== undefined, query.isError && !model);
  if (query.isError && isApiError(query.error) && [400, 404].includes(query.error.status)) return <NotFound />;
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
  // A new version (after a conflict reload) starts the form again from the server's data.
  return (
    <ModelForm key={`${model.id}-${model.version}`} {...props} model={model} reload={() => void query.refetch()} />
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
  reload,
}: RemoteAppProps & { model?: Model; reload?: () => void }) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const problemText = useProblemText();
  const baseId = useId();
  // #525: the model as the server holds it, as far as this form knows: as opened, then with the edit the server accepted
  // from this form. The version and "changed" are judged against it; the fields stay the teacher's.
  const [model, setModel] = useState(opened);
  const editing = model !== undefined;
  /** Arrived here after the create succeeded and its publish failed (MAJOR 4). */
  const publishFailed = (useLocation().state as { publishFailed?: boolean } | null)?.publishFailed === true;
  const [name, setName] = useState(opened?.name ?? '');
  const [description, setDescription] = useState(opened?.studentDescription ?? '');
  const [orientation, setOrientation] = useState<ModelOrientation | null>(opened?.orientation ?? null); // PV-14
  // #244: the edited model's files are entries from the start, in their groups, like uploads.
  const initial = useMemo(() => storedEntries(opened?.model, storedAreas(opened)), [opened]);
  const uploads = useUploads(undefined, initial, storedMode(opened?.model));
  const { entries } = uploads;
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
  const [saving, setSaving] = useState<Saving>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const createKey = useIdempotencyKey();
  /** The model is saved and only publishing it failed (#525), with the error when it happened on this page. */
  const [publishError, setPublishError] = useState<{ error?: unknown } | null>(publishFailed ? {} : null);
  /** #563: a publish of the author's `version` that had no answer; `known` = the model could be read after it. */
  const [unanswered, setUnanswered] = useState<{ version: number; known: boolean } | null>(null);
  const publishUnknown = unanswered?.known === false;
  /** #563: files were sent and how their processing ended is not known, so the next save sends them again. */
  const [filesUnknown, setFilesUnknown] = useState(false);
  const [askPublish, setAskPublish] = useState(false);
  /** Someone else changed the model: `saved` = after this save's edit; `created` = a model this form created. */
  const [conflict, setConflict] = useState<{ saved: boolean; created?: { id: string; name: string } } | null>(null);
  const [impact, setImpact] = useState<PendingImpact | null>(null);
  const [checkingImpact, setCheckingImpact] = useState(false);
  const { tree: built, unplaced } = buildTree(entries, mode, mainKey);
  /** The files differ from the stored tree (#244): only then the save replaces files (MOD-008, MOD-019 preview). */
  const filesChanged = editing ? filesUnknown || !sameAsStored(built, model.model) : entries.length > 0;

  const dirtyForm =
    filesChanged ||
    name.trim() !== (model?.name ?? '').trim() ||
    description.trim() !== (model?.studentDescription ?? '').trim() ||
    !sameOrientation(orientation, model?.orientation ?? null);
  const dirty = saving === null && dirtyForm;
  // #525: also a file that is not (yet) part of the tree, so that "everything is saved" is not said about it.
  const allSaved = !dirtyForm && unplaced.length === 0 && entries.every((e) => e.status === 'clean');
  /** What the fields hold now, for a save that ends after the teacher went on typing. */
  const fields = [name, description, orientation, entries, mainChoice];
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  const navigate = useNavigate();
  const guard = useLeaveGuard(dirty || entries.some((e) => e.status === 'uploading'), navigate);

  const colorFindings = useAreaColorChecks(entries);
  const { errors, warnings, pending } = formFindings({
    name,
    entries,
    mode,
    hasStoredFiles: initial.length > 0,
    colorFindings,
    mainKey,
  });
  const blocked = errors.length > 0 || saving !== null || checkingImpact;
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
  useEffect(() => {
    const removed = removedRef.current;
    if (!removed) return;
    removedRef.current = null;
    // The drop zone's button is the first one of the section.
    const target = removed.next
      ? document.getElementById(rowId(removed.next))
      : filesRef.current?.querySelector('button');
    target?.focus();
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
    const textures = entries.filter((e) => e.status === 'clean' && (e.check.type === 'jpeg' || e.check.type === 'png'));
    items.push({
      id: 'recognised',
      severity: 'ok',
      text: t('check.recognised', { type: model0.check.type!.toUpperCase(), count: textures.length }),
    });
  }
  function checkItem(finding: FormFinding, severity: 'error' | 'warning', index: number): CheckItem {
    return {
      id: `${severity}-${index}-${finding.code}-${finding.fileKey ?? ''}`,
      severity,
      text: findingText(t, finding),
      ...(finding.fileKey && entries.some((e) => e.key === finding.fileKey)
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

  /**
   * MOD-019 (R63): before a file replacement of an existing model is saved, ask the server what it would break. The
   * preview reads the checked uploads directly, so it answers before anything is processed. An impact (broken
   * questions or links, removed areas, or areas relinked by more than a new texture file – MOD-032, S5) opens the
   * dialog; none saves straight away. A failed preview saves nothing (the teacher retries).
   */
  async function requestSave(publish: boolean) {
    setAskPublish(false);
    if (!editing || !built || !filesChanged) return save(publish);
    setSaveError(null);
    setCheckingImpact(true);
    try {
      const found = await previewModelImpact(model.id!, { files: toApiTree(built) });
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
        (await getModel(model.id!).catch(() => undefined))?.processingState === 'processing'
      )
        setSaveError({ code: 'MODEL_PROCESSING' });
      // Nothing was sent, so after leaving (#584) it is certain that nothing was saved.
      else if (!guard.isOpen()) toastLeft(t('form.left.notSaved'));
      // Nothing was sent: an unanswered preview does not replace "the result of publishing is not known".
      else if (publishUnknown && isUnanswered(error)) setPublishError({ error });
      else setSaveError(error);
    } finally {
      setCheckingImpact(false);
    }
  }

  /** MOD-031 (PV-7): the dialog's preview again with the teacher's manual assignment of removed areas. */
  const recheckImpact = (areaMapping: AreaMapping[]) =>
    previewModelImpact(model!.id!, { files: toApiTree(built!), ...(areaMapping.length > 0 ? { areaMapping } : {}) });

  const create = (body: Parameters<typeof createModel>[0]) =>
    createModel(body, { headers: { 'Idempotency-Key': createKey.keyFor(body) } });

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

  async function save(publish: boolean, areaMapping: AreaMapping[] = []) {
    setAskPublish(false);
    setImpact(null);
    setSaveError(null);
    setPublishError(null);
    setSaving({ publish });
    // An edit sends the tree only when the files changed (#244): kept stored files are named by their ids (MOD-022).
    const tree = built && (!editing || filesChanged) ? toApiTree(built) : null;
    const studentDescription = description.trim() === '' ? null : description.trim();
    let created: string | null = null;
    /** The server took the edit (and raised the version), however its processing ends. */
    let accepted = false;
    /** How the processing ended, as far as it is known. */
    let processing: string | undefined;
    /** The model is on the server as edited: what fails from here on is only its publishing. */
    let saved = false;
    /** #563: after a publish without an answer the model turned out to be changed by someone else. */
    let changedByOthers = false;
    let stored = model;
    /**
     * publishModel of `own`, the version the author's content is at. Without an answer (#563) the model is read again:
     * it is returned when the publish is stored, else the publish's failure is thrown.
     */
    const sendPublish = async (modelId: string, own: number): Promise<Model | undefined> => {
      try {
        await publishModel(modelId, { version: own });
        return undefined;
      } catch (error) {
        if (!isUnanswered(error)) throw error;
        const found = await getModel(modelId).catch(() => undefined);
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
    /** The end of a publish that was found stored: what was typed meanwhile stays in the form, as unsaved. */
    const finishFound = (modelId: string, found: Model) => {
      const typed = fieldsRef.current.some((value, i) => value !== fields[i]);
      if (!editing || !typed) return finish(modelId, true);
      setModel(found);
      setSaving(null);
      events.emit('content:changed', { kind: 'model', id: modelId });
      successToast(t('form.savedPublished'));
    };
    try {
      // #563: an earlier publish without an answer may have been stored (also later than the read after it).
      if (stored && unanswered) {
        let found: Model;
        try {
          found = await getModel(stored.id!);
        } catch (error) {
          // Nothing was sent, so this is not "could not be saved": the result of the publish is still not known.
          setSaving(null);
          setUnanswered({ version: unanswered.version, known: false });
          setPublishError({ error });
          if (!guard.isOpen()) {
            if (dirtyForm) toastLeft(t('form.left.notSaved'));
            else if (publish) warnLeft(undefined); // the read failed: nothing refused
          }
          return;
        }
        if (publishedAt(found, unanswered.version)) {
          stored = { ...stored, state: found.state, version: found.version };
          setModel(stored);
        }
        setUnanswered(null);
      }
      // Publishing an unchanged draft (e.g. after a failed publish) is only the publish: nothing to save first.
      if (editing && publish && !dirtyForm) {
        saved = stored!.state !== 'published';
        const found = await sendPublish(stored!.id!, stored!.version ?? 1);
        if (found) finishFound(found.id!, found);
        else finish(stored!.id!, true);
        return;
      }
      // The version of the author's content (#564): a created model starts at 1, updateModel adds exactly one and the
      // processing none. Publishing it meets VERSION_CONFLICT after any other change.
      const version = stored ? (stored.version ?? 1) + 1 : 1;
      let operation = editing
        ? await updateModel(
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
          )
        : await create({ name: name.trim(), studentDescription, orientation, files: tree! });
      processing = operation.state;
      if (stored) {
        accepted = true;
        // #563: the form goes on from the raised version whatever happens next; the files change only when processed.
        stored = { ...stored, name: name.trim(), studentDescription, orientation, version };
        setModel(stored);
        if (tree) setFilesUnknown(true);
      }
      setSaving({ publish, operation });
      if (!TERMINAL.has(operation.state)) {
        const end = await followOperation(operation.id, {
          onOperation: (next) => setSaving({ publish, operation: next }),
        });
        if (end.operation) operation = end.operation;
      }
      processing = operation.state;
      // #524: the key lasts until the create's outcome is known, not only until it is accepted: after a failed
      // processing the same key would be answered with the failed operation.
      if (!editing && TERMINAL.has(operation.state)) createKey.done();
      // A failed processing leaves the files as they were before this save.
      if (operation.state === 'failed') setFilesUnknown(filesUnknown);
      if (operation.state !== 'succeeded') throw operation.error ?? new Error('model-processing did not succeed');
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
        if (found) return finishFound(modelId, found);
      }
      finish(modelId, publish);
    } catch (error) {
      createKey.failed(error);
      setSaving(null);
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
        // The model exists (a draft holding the uploads): a second "Publikovat" here would create it again and be
        // refused. Its edit page tells what happened and publishes only (MAJOR 4). After someone else's change the
        // dialog says so first, and leads there as well.
        events.emit('content:changed', { kind: 'model', id: created });
        if (changed) setConflict({ saved: true, created: { id: created, name: name.trim() } });
        else guard.release(hrefs.edit(basePath, created), { publishFailed: true });
      } else {
        if (accepted || saved) events.emit('content:changed', { kind: 'model', id: model!.id! });
        if (changed) setConflict({ saved: accepted });
        else if (saved) {
          setPublishError({ error });
          if (accepted && guard.isOpen()) void readPublishTarget(model!.id!);
        } else setSaveError(error);
      }
    }
  }

  /**
   * After a failed publish of a saved edit the form stays: the server's copy has the textures and areas of the new
   * files. Not awaited, and taken only while the form is still at that version; without it the form keeps what it sent.
   */
  async function readPublishTarget(modelId: string) {
    const current = await getModel(modelId).catch(() => undefined);
    if (current) setModel((held) => (held?.version === current.version ? current : held));
  }

  function finish(modelId: string, published: boolean) {
    events.emit('content:changed', { kind: 'model', id: modelId });
    successToast(published ? t('form.savedPublished') : editing ? t('form.saved') : t('form.created'));
    guard.release(hrefs.detail(basePath, modelId));
  }

  const closeConflict = () => {
    if (conflict?.created) guard.release(hrefs.edit(basePath, conflict.created.id));
    setConflict(null);
  };

  const tryPublish = () => (warnings.length > 0 ? setAskPublish(true) : void requestSave(true));
  const totalSize = entries.reduce((sum, e) => sum + e.file.size, 0);
  // #241: a preview once every file passed the checks and the tree has no error.
  const previewReady = built !== null && errors.length === 0 && pending === 0;
  const groups = {
    model: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'obj' || e.check.type === 'glb')),
    textures: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'jpeg' || e.check.type === 'png')),

    areas: entries.filter((e) => e.status !== 'invalid' && e.check.type === 'csv'),
    invalid: entries.filter((e) => e.status === 'invalid'),
  };
  const choosable = groups.textures.filter((e) => !isBackground(e));
  const removeFile = (key: string) => {
    const shown = [...groups.model, ...groups.textures, ...groups.areas, ...groups.invalid];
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
      checking: t('file.status.checking'),
      clean: t('file.status.clean'),
      blocked: t('file.status.blocked'),
      rejected: t('file.status.rejected'),
      interrupted: t('file.status.interrupted'),
    }[entry.status];
    const error =
      entry.status === 'invalid'
        ? entry.check.errors.map((f) => findingText(t, { ...f, fileName: entry.file.name })).join(' ')
        : entry.status === 'blocked' || entry.status === 'rejected' || entry.status === 'interrupted'
          ? entry.status === 'interrupted' && !isApiError(entry.problem)
            ? t('file.interrupted')
            : isApiError(entry.problem) && entry.problem.status === 429
              ? t('file.rateLimited')
              : problemText(entry.problem)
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

  const title = editing ? t('edit.titleOf', { name: model.name ?? t('common.unnamed') }) : t('create.title');
  const processing = saving?.operation?.progress;

  return (
    <Page title={title}>
      <nav aria-label={t('detail.breadcrumb')} className={styles.crumbs}>
        <Link to={hrefs.list(basePath)}>{t('page.title')}</Link>
      </nav>

      <div className={styles.bar} role="region" aria-label={t('form.bar')}>
        <div className={styles.barInfo}>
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
          <span>{t('form.files', { count: entries.length, size: sizeText(totalSize) })}</span>
          <span className={errors.length ? styles.barErrors : warnings.length ? styles.barWarnings : undefined}>
            {t('form.checkSummary', { errors: errors.length, warnings: warnings.length })}
          </span>
          {pending > 0 ? <span>{t('form.checking', { count: pending })}</span> : null}
        </div>
        <div className={styles.barActions}>
          <Button
            variant="quiet"
            onPress={() => guard.go(editing ? hrefs.detail(basePath, model.id!) : hrefs.list(basePath))}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="secondary"
            isDisabled={blocked}
            isPending={(saving !== null && !saving.publish) || (checkingImpact && impact === null)}
            pendingLabel={checkingImpact ? t('form.impact.checking') : t('form.saving')}
            onPress={() => void requestSave(false)}
            aria-describedby={`${baseId}-blocked`}
          >
            {editing ? t('form.save') : t('form.saveDraft')}
          </Button>
          <Button
            isDisabled={blocked}
            isPending={saving !== null && saving.publish}
            pendingLabel={t('form.saving')}
            onPress={tryPublish}
            aria-describedby={`${baseId}-blocked`}
          >
            {t('form.publish')}
          </Button>
        </div>
        <p id={`${baseId}-blocked`} className={styles.barHint}>
          {pending > 0 ? t('form.publishAfterCheck') : errors.length > 0 ? t('form.fixErrors') : ''}
        </p>
      </div>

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
        <Notification
          tone="warning"
          title={publishUnknown ? t('form.publishUnknown.title') : t('form.publishFailed.title')}
        >
          {publishError.error ? <p>{problemText(publishError.error)}</p> : null}
          {allSaved ? (publishUnknown ? t('form.publishUnknown.text') : t('form.publishFailed.text')) : null}
        </Notification>
      ) : null}
      {saveError ? (
        <Notification tone="danger" title={t('form.saveFailed')}>
          {problemText(saveError)}
        </Notification>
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
        <h2 id={`${baseId}-preview`} className={styles.h2}>
          {t('form.preview.title')}
        </h2>
        {previewReady ? (
          <>
            <Button variant="secondary" aria-expanded={previewOpen} onPress={() => setPreviewOpen((v) => !v)}>
              {previewOpen ? t('form.preview.hide') : t('form.preview.show')}
            </Button>
            {previewOpen ? (
              <LazySection fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
                <FormPreview
                  entries={entries}
                  mode={mode}
                  mainKey={mainKey}
                  model={model}
                  name={name}
                  orientation={orientation}
                />
              </LazySection>
            ) : null}
          </>
        ) : (
          <p className={styles.hint}>{t('form.preview.notYet')}</p>
        )}
      </section>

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
            <Button variant="quiet" onPress={() => void requestSave(false)}>
              {editing ? t('form.save') : t('form.saveDraft')}
            </Button>
            <Button onPress={() => void requestSave(true)}>{t('form.warningsDialog.publish')}</Button>
          </>
        )}
      >
        <p>{t('form.warningsDialog.text')}</p>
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
        onBack={() => setImpact(null)}
        onSave={(publish, areaMapping) => void save(publish, areaMapping)}
      />

      <LazyDialog
        isOpen={guard.pending !== null}
        onOpenChange={(open) => !open && guard.stay()}
        role="alertdialog"
        title={t('form.leave.title')}
        closeLabel={t('common.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={guard.leave}>
              {t('form.leave.leave')}
            </Button>
            <Button onPress={guard.stay}>{t('form.leave.stay')}</Button>
          </>
        )}
      >
        <p>{pending > 0 ? t('form.leave.uploading', { count: pending }) : t('form.leave.text')}</p>
      </LazyDialog>

      <LazyDialog
        isOpen={conflict !== null}
        onOpenChange={(open) => !open && closeConflict()}
        role="alertdialog"
        title={t('conflict.title')}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            {conflict?.created ? null : (
              <Button variant="secondary" onPress={close}>
                {t('conflict.back')}
              </Button>
            )}
            <Button
              onPress={() => {
                if (conflict?.created) return closeConflict();
                setConflict(null);
                guard.release(window.location.pathname);
                reload?.();
              }}
            >
              {t('conflict.reload')}
            </Button>
          </>
        )}
      >
        <p>
          {conflict?.saved
            ? t('conflict.savedText', { name: conflict.created?.name ?? model?.name ?? '' })
            : t('conflict.text', { name: model?.name ?? '' })}
        </p>
      </LazyDialog>
    </Page>
  );
}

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
