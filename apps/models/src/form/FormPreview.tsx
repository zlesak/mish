// The model preview of the upload/edit form (#241): the same viewer and texture switch as the model detail, over the
// form's files before they are saved – new files from the browser (object URLs, never uploaded again), kept files of
// an edited model from the API (token as a header, R16). Its own chunk, so @mish/3d-viewer and three load only when
// the teacher opens the preview (lazy rule: the viewer only where a scene is shown).
import { useEffect, useMemo, useState } from 'react';
import { defaultFileUrl, type ModelDetailInput } from '@mish/3d-viewer';
import type { Model, ModelOrientation } from '@mish/api-client/models';
import Scene from '../detail/Scene';
import { buildTree, type FileEntry, type GlbTextureMode } from './files';

export interface FormPreviewProps {
  entries: readonly FileEntry[];
  mode: GlbTextureMode;
  mainKey: string | null;
  /** The edited model (its kept files are read through the API); absent for a new model. */
  model?: Model | undefined;
  name: string;
  /** The orientation chosen in the form (PV-14): the preview's view cube names the views by it. */
  orientation?: ModelOrientation | null;
}

/** A file the browser still has: not uploaded yet, or sent from this form. */
const isLocal = (entry: FileEntry) => !entry.stored || entry.stored.local === true;

/** Id of the preview model in the viewer (no server id before saving). */
const PREVIEW_ID = 'nahled';

export default function FormPreview({ entries, mode, mainKey, model, name, orientation = null }: FormPreviewProps) {
  const { tree } = buildTree(entries, mode, mainKey);
  const byUpload = useMemo(() => new Map(entries.map((e) => [e.uploadId, e])), [entries]);

  // Object URLs of the new files (made with the files, never uploaded again), revoked when they change or the preview
  // closes.
  const urls = useMemo(() => {
    const made = new Map<string, string>();
    for (const entry of entries)
      if (isLocal(entry) && entry.uploadId && entry.status === 'clean')
        made.set(entry.uploadId, URL.createObjectURL(entry.file as unknown as Blob));
    return made;
  }, [entries]);
  useEffect(
    () => () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
    },
    [urls],
  );

  // CSV texts: new files read in the browser, kept ones from the detail's csvContent.
  const [csvTexts, setCsvTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    let cancelled = false;
    const stored = new Map<string, string>();
    for (const texture of model?.model?.relatedFiles ?? []) {
      const csv = (texture.relatedFiles ?? []).find((f) => f.senseType === 'CSV_FILE');
      const content = model?.otherTextures?.find((t) => t.textureFileId === texture.id)?.csvContent;
      if (csv?.id && content) stored.set(csv.id, content);
    }
    const fresh = entries.filter((e) => isLocal(e) && e.check.type === 'csv' && e.uploadId);
    void Promise.all(fresh.map(async (e) => [e.uploadId!, await e.file.slice().text()] as const)).then((read) => {
      if (!cancelled) setCsvTexts(new Map([...stored, ...read]));
    });
    return () => {
      cancelled = true;
    };
  }, [entries, model]);

  if (!tree) return null;
  const textures = tree.relatedFiles ?? [];
  const main = textures.find((n) => n.fileSenseType === 'MAIN_TEXTURE');
  const detail: ModelDetailInput & { orientation: ModelOrientation | null } = {
    id: PREVIEW_ID,
    name,
    orientation,
    model: { id: tree.uploadId },
    mainTexture: main ? { id: main.uploadId, name: main.name ?? null, textureFileId: main.uploadId } : null,
    otherTextures: textures
      .filter((n) => n.fileSenseType === 'OTHER_TEXTURE')
      .map((n) => {
        const csv = (n.relatedFiles ?? []).find((c) => c.fileSenseType === 'CSV_FILE');
        return {
          id: n.uploadId,
          name: n.name ?? null,
          textureFileId: n.uploadId,
          csvContent: csv ? (csvTexts.get(csv.uploadId) ?? null) : null,
        };
      }),
  };
  const fileUrl = (_modelId: string, fileId: string) =>
    urls.get(fileId) ?? (model?.id && byUpload.get(fileId)?.stored ? defaultFileUrl(model.id, fileId) : '');
  return <Scene model={detail} fileUrl={fileUrl} />;
}
