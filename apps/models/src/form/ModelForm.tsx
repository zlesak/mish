// The form of a model: the page of its two addresses, and the fields, files, check and preview put together. The save
// is useModelSave's.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { editorQuery, editorQueryKey, isApiError } from '@mish/api-client';
import { getGetModelQueryKey, useGetModel, type Model, type ModelOrientation } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { parseAreasCsv } from '@mish/model-files';
import { Button, linkButtonClass } from '@mish/ui/button';
import { useCreatedForm } from '@mish/ui/leave-guard';
import { usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { useAreaColorChecks } from './areaColors';
import { BasicsPanel } from './BasicsPanel';
import { originValues } from './details';
import { ModelCheck, useCheckItems } from './ModelCheck';
import { FilesSection } from './FilesSection';
import { fileRowId } from './fileText';
import {
  buildTree,
  formFindings,
  mainKeyFor,
  modelEntry,
  storedEntries,
  storedMode,
  type GlbTextureMode,
} from './files';
import { ImpactDialog } from './ImpactDialog';
import { ModelSaveBar } from './ModelSaveBar';
import { OrientationField } from './OrientationField';
import { PictureSection } from './PictureSection';
import { PreviewSection } from './PreviewSection';
import { LeaveDialog, VersionConflictDialog, WarningsDialog } from './SaveDialogs';
import { SaveNotices } from './SaveNotices';
import { UploadConflictDialog } from './UploadConflictDialog';
import { useModelSave } from './useModelSave';
import { useUploads } from './useUploads';
import styles from './ModelForm.module.css';

/**
 * `/models/new` (teacher, guarded in App): upload a new model (#23, #44, #86, boards MNahrani, MAntivir, MStavy2).
 * `/models/:modelId/edit` (teacher or admin; only the owner or an admin may save, D1). One page for both, so
 * that the form which creates a model can go on under its edit address.
 */
export function ModelFormPage(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  const { Page, basePath } = props;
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
  if (!model && query.isError && isApiError(query.error) && [400, 403, 404, 410].includes(query.error.status))
    return (
      <UnavailablePage
        Page={Page}
        error={query.error}
        focusHeading
        classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
        back={[{ to: hrefs.list(basePath), label: t('detail.backToList') }]}
      />
    );
  if (form.own && model) form.release();
  if (id === undefined || (form.own && !model))
    return <ModelForm key={form.key} {...props} onCreated={form.setCreated} reload={reload} />;
  if (!model && query.isError)
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('detail.error')}
        text={problemText(query.error)}
        alert
        actions={
          <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
            {t('common.retry')}
          </Button>
        }
        error={query.error}
      />
    );
  if (!model)
    return (
      <Page title={t('edit.title')}>
        <Skeleton label={t('detail.loading')} rows={4} />
      </Page>
    );
  if (!viewer.canManage(model))
    return (
      <StatePage
        Page={Page}
        kind="forbidden"
        title={
          model.ownerName === undefined
            ? t('edit.notOwner.unnamed')
            : t('edit.notOwner.title', { owner: model.ownerName ?? t('list.meta.unknownOwner') })
        }
        focusHeading
        text={t('edit.notOwner.text')}
        actions={
          <Link className={linkButtonClass('primary')} to={hrefs.detail(basePath, modelId)}>
            {t('edit.backToDetail')}
          </Link>
        }
      />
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
  const baseId = useId();
  const [name, setName] = useState(opened?.name ?? '');
  const [description, setDescription] = useState(opened?.studentDescription ?? '');
  const [orientation, setOrientation] = useState<ModelOrientation | null>(opened?.orientation ?? null); // PV-14
  const [origin, setOrigin] = useState(() => originValues(opened?.origin));
  // #244: the edited model's files are entries from the start, in their groups, like uploads.
  const initial = useMemo(() => storedEntries(opened?.model, storedAreas(opened), storedNames(opened)), [opened]);
  const uploads = useUploads(undefined, initial, storedMode(opened?.model));
  const { entries, picked } = uploads;
  // The GLB keeps its own texture: every image is an other texture, there is no main one to choose.
  // #262: judged by the current model file, like files.ts buildTree: `additional` set for a GLB means nothing once the
  // GLB is replaced by an OBJ (it has no own texture), so the main texture is chosen again.
  const glbOwn =
    uploads.mode === 'additional' &&
    modelEntry(entries.filter((e) => e.status === 'clean' && e.uploadId && e.check.type))?.check.type === 'glb';
  const mode: GlbTextureMode = uploads.mode === 'additional' && !glbOwn ? 'undecided' : uploads.mode;
  // #241: the texture the teacher chose as the main one; until then the stored main texture or the first image.
  const [mainChoice, setMainChoice] = useState<string | null>(null);
  const mainKey = mainKeyFor(entries, mainChoice, mode);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(highlightTimerRef.current), []);
  /**
   * "Přejít na soubor" (#241): the row of the file takes the focus (it is announced) and stays marked for a while,
   * so the eye finds it among the others – the link alone only scrolled to the group.
   */
  const goToFile = (key: string) => {
    const row = document.getElementById(fileRowId(baseId, key));
    if (row) {
      row.scrollIntoView?.({ block: 'center' });
      row.focus({ preventScroll: true });
    }
    setHighlighted(key);
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
  };

  const barRef = useRef<HTMLDivElement>(null);
  // How often a save was pressed while the check had errors; forgotten once there are none.
  const [refusals, setRefusals] = useState(0);
  const { tree: built, unplaced } = buildTree(entries, mode, mainKey);
  const colorFindings = useAreaColorChecks(entries);
  const { errors, warnings, pending } = formFindings({
    name,
    entries,
    mode,
    hasStoredFiles: initial.length > 0,
    colorFindings,
    mainKey,
    picked,
    origin,
  });
  if (refusals > 0 && errors.length === 0) setRefusals(0);
  const refused = refusals > 0;
  const items = useCheckItems({
    errors,
    warnings,
    entries,
    picked,
    noOrientation: orientation === null,
    refused,
    baseId,
    goToFile,
  });
  const {
    state,
    picture,
    model,
    editing,
    dirty,
    allSaved,
    publishUnknown,
    sending,
    takesLong,
    guard,
    requestSave,
    tryPublish,
    save,
    recheckImpact,
    loadCurrent,
    dismissConflict,
    closePublishQuestion,
    saveDraftFromQuestion,
    dismissImpact,
    cancel,
  } = useModelSave({
    opened,
    reloaded,
    basePath,
    events,
    onCreated,
    reload,
    fields: { name, description, orientation, origin, mainChoice },
    uploads,
    built,
    unplaced,
    checks: { errors, warnings, pending },
    barRef,
    onRefused: () => setRefusals((n) => n + 1),
    focusFile: (key) => document.getElementById(fileRowId(baseId, key))?.focus(),
  });
  const published = model?.state === 'published';
  const title = editing ? t('edit.titleOf', { name: model?.name ?? t('common.unnamed') }) : t('create.title');
  return (
    <Page title={title}>
      <nav aria-label={t('detail.breadcrumb')} className={styles.crumbs}>
        <Link to={hrefs.list(basePath)}>{t('page.title')}</Link>
      </nav>

      <SaveNotices
        state={state}
        reloaded={reloaded}
        published={published}
        publishUnknown={publishUnknown}
        allSaved={allSaved}
        onReload={() => void loadCurrent()}
      />
      <ModelCheck items={items} />

      <BasicsPanel
        baseId={baseId}
        name={name}
        onName={setName}
        description={description}
        onDescription={setDescription}
        origin={origin}
        onOrigin={setOrigin}
        nameError={refused && name.trim() === '' ? t('check.FORM_NAME_MISSING') : undefined}
      />

      <FilesSection
        baseId={baseId}
        uploads={uploads}
        hasStoredFiles={editing && initial.length > 0}
        highlighted={highlighted}
        mainKey={mainKey}
        glbOwn={glbOwn}
        onMainChoice={setMainChoice}
      />

      {/* What the model looks like: the 3D preview with its orientation, and the picture the lists show. */}
      <section aria-labelledby={`${baseId}-look`} className={styles.panel}>
        <h2 id={`${baseId}-look`} className={styles.h2}>
          {t('form.look.title')}
        </h2>
        <div className={styles.look}>
          <PreviewSection
            baseId={baseId}
            ready={built !== null && errors.length === 0 && pending === 0}
            entries={entries}
            mode={mode}
            mainChoice={mainChoice}
            model={model}
            name={name}
            orientation={orientation}
          >
            <OrientationField value={orientation} onChange={setOrientation} />
          </PreviewSection>
          <PictureSection baseId={baseId} picture={picture} modelId={model?.id} name={name.trim()} />
        </div>
      </section>

      <ModelSaveBar
        ref={barRef}
        baseId={baseId}
        state={state}
        published={published}
        publishUnknown={publishUnknown}
        sending={sending}
        takesLong={takesLong}
        pending={pending}
        refusals={refusals}
        findings={items.filter((item) => item.severity === 'error')}
        files={{
          count: entries.length + picked.length,
          size: [...entries, ...picked].reduce((sum, e) => sum + e.file.size, 0),
        }}
        onCancel={cancel}
        onSaveDraft={() => void requestSave(false)}
        onPublish={tryPublish}
      />

      <UploadConflictDialog pending={uploads.conflict} />

      <WarningsDialog
        open={state.askPublish}
        warnings={warnings}
        published={published}
        onClose={closePublishQuestion}
        onSaveDraft={saveDraftFromQuestion}
        onPublish={() => void requestSave(true)}
      />

      <ImpactDialog
        pending={state.impact}
        model={model}
        recheck={recheckImpact}
        onBack={dismissImpact}
        onSave={(publish, areaMapping) => void save(publish, areaMapping)}
      />

      <LeaveDialog guard={guard} sending={sending} pending={pending} />

      <VersionConflictDialog
        conflict={state.conflict}
        name={model?.name ?? ''}
        dirty={dirty}
        onDismiss={dismissConflict}
        onReload={() => void loadCurrent()}
      />
    </Page>
  );
}
