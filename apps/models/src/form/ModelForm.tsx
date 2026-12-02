import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { followOperation, isApiError } from '@mish/api-client';
import {
  createModel,
  getModel,
  previewModelImpact,
  publishModel,
  updateModel,
  useGetModel,
  type Model,
  type ModelImpact,
} from '@mish/api-client/models';
import type { Operation } from '@mish/api-client/operations';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { DropZone, FileGroup } from '@mish/ui/drop-zone';
import { FileList, FileRow, type FileStatus } from '@mish/ui/file-list';
import { Notification } from '@mish/ui/notification';
import { Progress } from '@mish/ui/progress';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { LazyDialog } from '../common/LazyDialog';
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
  type FileEntry,
  type FormFinding,
  type GlbTextureMode,
} from './files';
import { findingText } from './findingText';
import { useUploads, type PendingConflict } from './useUploads';
import styles from './ModelForm.module.css';

const MB = 1024 * 1024;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

type Saving = null | { publish: boolean; operation?: Operation };

/** What a file replacement would break (MOD-019), waiting for "Zpět k úpravám" / "Uložit i tak". */
type PendingImpact = null | { publish: boolean; impact: ModelImpact };

const hasImpact = (impact: ModelImpact) => impact.quizzes.length > 0 || impact.chapters.length > 0;

/** `/models/novy` (teacher, guarded in App): upload a new model (#23, #44, #86, boards MNahrani, MAntivir, MStavy2). */
export function ModelCreatePage(props: RemoteAppProps) {
  return <ModelForm {...props} />;
}

/** `/models/:modelId/upravit` (teacher, guarded in App; only the owner or an admin may save, D1). */
export function ModelEditPage(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  const { Page, NotFound, basePath } = props;
  const viewer = useViewer();
  const problemText = useProblemText();
  const modelId = useParams().modelId ?? '';
  const query = useGetModel(modelId, {
    query: { retry: (count, error) => !(isApiError(error) && error.status < 500) && count < 2 },
  });
  if (query.isError && isApiError(query.error) && [400, 404].includes(query.error.status)) return <NotFound />;
  const model = query.data;
  if (!model)
    return (
      <Page title={t('edit.title')}>
        {query.isError ? (
          <Notification tone="danger" title={t('detail.error')}>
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
const FormPreview = lazy(() => import('./FormPreview'));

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

function ModelForm({ Page, basePath, events, model, reload }: RemoteAppProps & { model?: Model; reload?: () => void }) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const problemText = useProblemText();
  const baseId = useId();
  const editing = model !== undefined;
  /** Arrived here after the create succeeded and its publish failed (MAJOR 4). */
  const publishFailed = (useLocation().state as { publishFailed?: boolean } | null)?.publishFailed === true;
  const [name, setName] = useState(model?.name ?? '');
  const [description, setDescription] = useState(model?.studentDescription ?? '');
  // #244: the edited model's files are entries from the start, in their groups, like uploads.
  const initial = useMemo(() => storedEntries(model?.model, storedAreas(model)), [model]);
  const uploads = useUploads(undefined, initial, storedMode(model?.model));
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
  const [askPublish, setAskPublish] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [impact, setImpact] = useState<PendingImpact>(null);
  const [checkingImpact, setCheckingImpact] = useState(false);
  const built = buildTree(entries, mode, mainKey).tree;
  /** The files differ from the stored tree (#244): only then the save replaces files (MOD-008, MOD-019 preview). */
  const filesChanged = editing ? !sameAsStored(built, model.model) : entries.length > 0;

  const dirtyForm = filesChanged || name !== (model?.name ?? '') || description !== (model?.studentDescription ?? '');
  const dirty = saving === null && dirtyForm;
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
   * preview reads the checked uploads directly, so it answers before anything is processed. An impact opens the
   * dialog; none saves straight away. A failed preview saves nothing (the teacher retries).
   */
  async function requestSave(publish: boolean) {
    setAskPublish(false);
    if (!editing || !built || !filesChanged) return save(publish);
    setSaveError(null);
    setCheckingImpact(true);
    try {
      const found = await previewModelImpact(model.id!, { files: toApiTree(built) });
      if (hasImpact(found)) setImpact({ publish, impact: found });
      else await save(publish);
    } catch (error) {
      setSaveError(error);
    } finally {
      setCheckingImpact(false);
    }
  }

  async function save(publish: boolean) {
    setAskPublish(false);
    setImpact(null);
    setSaveError(null);
    setSaving({ publish });
    // An edit sends the tree only when the files changed (#244): kept stored files are named by their ids (MOD-022).
    const tree = built && (!editing || filesChanged) ? toApiTree(built) : null;
    const headers = { 'Idempotency-Key': crypto.randomUUID() };
    const studentDescription = description.trim() === '' ? null : description.trim();
    let created: string | null = null;
    try {
      // Publishing an unchanged draft (e.g. after a failed publish) is only the publish: nothing to save first.
      if (editing && publish && !dirtyForm) {
        await publishModel(model.id!, { version: model.version ?? 1 });
        finish(model.id!, true);
        return;
      }
      let operation = editing
        ? await updateModel(
            model.id!,
            { name: name.trim(), studentDescription, version: model.version ?? 1, ...(tree ? { files: tree } : {}) },
            { headers },
          )
        : await createModel({ name: name.trim(), studentDescription, files: tree! }, { headers });
      setSaving({ publish, operation });
      if (!TERMINAL.has(operation.state)) {
        const end = await followOperation(operation.id, {
          onOperation: (next) => setSaving({ publish, operation: next }),
        });
        if (end.operation) operation = end.operation;
      }
      if (operation.state !== 'succeeded') throw operation.error ?? new Error('model-processing did not succeed');
      const modelId = operation.resource?.id ?? model?.id ?? '';
      if (!editing) created = modelId;
      if (publish) {
        const current = await getModel(modelId);
        await publishModel(modelId, { version: current.version ?? 1 });
      }
      finish(modelId, publish);
    } catch (error) {
      setSaving(null);
      if (created !== null) {
        // The model exists (a draft holding the uploads): a second "Publikovat" here would create it again and be
        // refused. Its edit page tells what happened and publishes only (MAJOR 4).
        events.emit('content:changed', { kind: 'model', id: created });
        guard.release(hrefs.edit(basePath, created), { publishFailed: true });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') setConflictOpen(true);
      else setSaveError(error);
    }
  }

  function finish(modelId: string, published: boolean) {
    events.emit('content:changed', { kind: 'model', id: modelId });
    showToast({
      tone: 'success',
      title: published ? t('form.savedPublished') : editing ? t('form.saved') : t('form.created'),
    });
    guard.release(hrefs.detail(basePath, modelId));
  }

  const tryPublish = () => (warnings.length > 0 ? setAskPublish(true) : void requestSave(true));
  const totalSize = entries.reduce((sum, e) => sum + e.file.size, 0);
  const removeAsked = (entry: FileEntry) =>
    entry.check.type === 'obj' || entry.check.type === 'glb' ? setConfirmRemove(entry) : uploads.remove(entry.key);
  // #241: a preview once every file passed the checks and the tree has no error.
  const previewReady = built !== null && errors.length === 0 && pending === 0;
  const groups = {
    model: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'obj' || e.check.type === 'glb')),
    textures: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'jpeg' || e.check.type === 'png')),

    areas: entries.filter((e) => e.status !== 'invalid' && e.check.type === 'csv'),
    invalid: entries.filter((e) => e.status === 'invalid'),
  };
  const choosable = groups.textures.filter((e) => !isBackground(e));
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
              <Button variant="secondary" onPress={() => uploads.retry(entry.key)}>
                {t('file.retry')}
                <span className={styles.visuallyHidden}> {entry.file.name}</span>
              </Button>
            ) : null}
            <Button variant="quiet" onPress={() => removeAsked(entry)}>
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
            label={model?.state === 'published' ? t('state.published') : t('state.draft')}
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
      {publishFailed && !saveError ? (
        <Notification tone="warning" title={t('form.publishFailed.title')}>
          {t('form.publishFailed.text')}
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
      </section>

      <section aria-labelledby={`${baseId}-files`} className={styles.panel}>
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
              <Suspense fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
                <FormPreview entries={entries} mode={mode} mainKey={mainKey} model={model} name={name} />
              </Suspense>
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
                if (confirmRemove) uploads.remove(confirmRemove.key);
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

      <ImpactDialog pending={impact} onBack={() => setImpact(null)} onSave={(publish) => void save(publish)} />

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
        isOpen={conflictOpen}
        onOpenChange={(open) => !open && setConflictOpen(false)}
        role="alertdialog"
        title={t('conflict.title')}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('conflict.back')}
            </Button>
            <Button
              onPress={() => {
                setConflictOpen(false);
                guard.release(window.location.pathname);
                reload?.();
              }}
            >
              {t('conflict.reload')}
            </Button>
          </>
        )}
      >
        <p>{t('conflict.text', { name: model?.name ?? '' })}</p>
      </LazyDialog>
    </Page>
  );
}

/**
 * MOD-019 dialog (board MStavy2 "Odebraná oblast je odpovědí v kvízu"): the quiz questions and chapter links a file
 * replacement would break, each with a link to its editor in a new tab (the form keeps its uploads), then
 * "Zpět k úpravám" or "Uložit i tak". The API gives numbers and reasons only, never the area (the quiz's key).
 */
function ImpactDialog({
  pending,
  onBack,
  onSave,
}: {
  pending: PendingImpact;
  onBack: () => void;
  onSave: (publish: boolean) => void;
}) {
  const { t } = useTranslation('models');
  if (!pending) return null;
  const { quizzes, chapters } = pending.impact;
  const questions = quizzes.reduce((sum, q) => sum + q.questions.length, 0);
  const links = chapters.reduce((sum, c) => sum + c.links, 0);
  const textureRemoved = quizzes.some((q) => q.questions.some((x) => x.reason === 'TEXTURE_REMOVED'));
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => !open && onBack()}
      role="alertdialog"
      title={t('form.impact.title')}
      closeLabel={t('common.close')}
      actions={() => (
        <>
          <Button variant="secondary" onPress={onBack}>
            {t('form.impact.back')}
          </Button>
          <Button onPress={() => onSave(pending.publish)}>{t('form.impact.save')}</Button>
        </>
      )}
    >
      <p>
        {[
          questions > 0 ? t('form.impact.questions', { count: questions, quizzes: quizzes.length }) : null,
          links > 0 ? t('form.impact.links', { count: links, chapters: chapters.length }) : null,
        ]
          .filter(Boolean)
          .join(' ')}
      </p>
      <ul className={styles.impact}>
        {quizzes.map((quiz) => (
          <li key={`q-${quiz.quizId}`}>
            <span className={styles.kind}>{t('form.impact.quiz')}</span>{' '}
            <a href={`/quizzes/${encodeURIComponent(quiz.quizId)}/upravit`} target="_blank" rel="noopener noreferrer">
              {quiz.name}
              <span className={styles.visuallyHidden}> {t('form.impact.newWindow')}</span>
            </a>
            {', '}
            {t('form.impact.questionNumbers', {
              count: quiz.questions.length,
              numbers: quiz.questions.map((q) => q.number).join(', '),
            })}
          </li>
        ))}
        {chapters.map((chapter) => (
          <li key={`c-${chapter.chapterId}`}>
            <span className={styles.kind}>{t('form.impact.chapter')}</span>{' '}
            <a
              href={`/chapters/${encodeURIComponent(chapter.chapterId)}/upravit`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {chapter.name ?? t('detail.usage.unnamedChapter', { id: chapter.chapterId })}
              <span className={styles.visuallyHidden}> {t('form.impact.newWindow')}</span>
            </a>
            {', '}
            {t('form.impact.linkCount', { count: chapter.links })}
          </li>
        ))}
      </ul>
      {textureRemoved ? <p>{t('form.impact.textureIds')}</p> : null}
      {quizzes.length > 0 ? <p>{t('form.impact.after')}</p> : null}
    </LazyDialog>
  );
}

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
