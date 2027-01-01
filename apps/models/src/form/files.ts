// The files of the upload form as data: their states, the conflicts a newly dropped file causes, the tree sent with
// createModel / updateModel (@mish/model-files assembleFileTree, FILE-012/013) and the findings of the Kontrola panel.
// Pure, so the rules have unit tests; ModelForm only renders them.
import {
  assembleFileTree,
  baseName,
  type FileFinding,
  type FileSenseType,
  type InputFileDesc,
  type UnplacedReason,
  uploadIdsOf,
} from '@mish/model-files';
import type { ModelFile } from '@mish/api-client/models';
import type { LocalCheck, PickedFile } from './checks';

export type EntryStatus =
  /** Refused by the checks in the browser; never uploaded. */
  | 'invalid'
  | 'uploading'
  /** Uploaded; the server's `file-check` (antivirus, type) runs. */
  | 'checking'
  | 'clean'
  /** The antivirus found malware: the server deleted it (MALWARE_DETECTED, R31). */
  | 'blocked'
  /** The server refused it (type, size, empty). */
  | 'rejected'
  /** The upload broke off or its check could not be followed: "Zkusit znovu" uploads this one file again (R30). */
  | 'interrupted';

export interface FileEntry {
  readonly key: string;
  readonly file: PickedFile;
  readonly check: LocalCheck;
  readonly status: EntryStatus;
  /** 0–100 while uploading. */
  readonly progress: number;
  /** While checking: the antivirus has not answered yet and the server tries again (#723). */
  readonly delayed?: boolean;
  readonly uploadId?: string;
  /** The server's refusal (ApiError / Problem) for blocked, rejected and interrupted files. */
  readonly problem?: unknown;
  /** One key per file (uploadModelFile); a retry after an interruption gets a new one. */
  readonly idempotencyKey: string;
  /** Name of a texture for students (tree node `name`); defaults to the file name without its extension. */
  readonly label: string;
  /**
   * A file of the edited model's current tree (#244, MOD-022): shown like an upload, `uploadId` = its stored id, kept
   * when the tree names it again. `role` is its place in the stored tree; `parentKey` the texture a stored CSV is of.
   */
  readonly stored?: {
    readonly role: FileSenseType;
    readonly parentKey?: string;
    readonly fileName?: string;
    /** Sent from this form, which still has the bytes. */
    readonly local?: boolean;
  };
  /** The texture an areas file stays with after a replacement of either of the two (before `stored.parentKey`). */
  readonly csvOf?: string;
  /** The stored file this new one takes the place of: it comes back when the new one is removed. */
  readonly replaced?: FileEntry;
  /**
   * Of a new file: the uploads it took the place of, the latest first. Which of them the model holds is known only
   * when it is sent (withReplacements, afterSave): the form stays after some saves.
   */
  readonly standsFor?: readonly string[];
  /** The keys of the entries this one stands in place of: a choice made of one of them is this one's. */
  readonly tookPlaceOf?: readonly string[];
  /** Of a stored model file: the answer about the GLB's own textures that "Odebrat" of its replacement brings back. */
  readonly restoreMode?: GlbTextureMode;
  /** The answer about a GLB's own texture given before this model file replaced another (#805). */
  readonly answer?: GlbTextureMode;
  /** Added under the name of a refused or failed file, whose place it took (MOD-044). */
  readonly tookOver?: boolean;
}

/** The texture an areas file stays with whatever its own name says; undefined: it is paired by name. */
export const textureOf = (entry: Pick<FileEntry, 'csvOf' | 'stored'>) => entry.csvOf ?? entry.stored?.parentKey;

/**
 * The texture an areas file is kept with: the one it names, or the new one in that one's place. So the links never
 * have to be rewritten when a picture is replaced or comes back.
 */
const keptWith = (entries: readonly FileEntry[], areas: FileEntry) => {
  const key = textureOf(areas);
  return key ? (entries.find((e) => e.key === key) ?? entries.find((e) => e.replaced?.key === key)) : undefined;
};

/** The name a texture is paired with an areas file by: a stored one has its name for students only. */
const pairBase = (texture: FileEntry) => (texture.stored ? texture.label : defaultLabel(texture.file.name));

const comparable = (name: string) => name.trim().normalize('NFC').toLowerCase();

/** A file that did not get through: refused by the browser or the server, or broken off on the way. */
const failed = ({ status }: FileEntry) => ['invalid', 'blocked', 'rejected', 'interrupted'].includes(status);

/** The failed files a file named `name` takes the place of without a question (MOD-044). */
export const failedNamesakes = (entries: readonly FileEntry[], name: string): FileEntry[] =>
  entries.filter((e) => !e.stored && failed(e) && comparable(e.file.name) === comparable(name));

/**
 * `candidate` in the place of the failed file `old`: what was decided about that one holds for it too (the stored file
 * it stands for, the texture of an areas file, the name for students, the answer about a GLB's own texture).
 */
export function takingOver(candidate: FileEntry, old: FileEntry): FileEntry {
  const { replaced, standsFor, csvOf, answer } = old;
  return {
    ...candidate,
    tookOver: true,
    tookPlaceOf: [old.key, ...(old.tookPlaceOf ?? [])],
    ...(replaced ? { replaced } : {}),
    ...(standsFor ? { standsFor } : {}),
    ...(csvOf ? { csvOf } : {}),
    ...(answer ? { answer } : {}),
    ...(old.label === defaultLabel(old.file.name) ? {} : { label: old.label }),
  };
}

/** The stored tree of a model as getModel returns it (`Model.model`, model.yaml ModelFile). */
export interface StoredFileNode {
  readonly id?: string;
  readonly name?: string | null;
  readonly senseType?: FileSenseType;
  readonly size?: number;
  readonly relatedFiles?: readonly StoredFileNode[];
}

const extensionType = (name: string): 'obj' | 'glb' | 'jpeg' | 'png' | 'csv' | null => {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return ext === 'obj' || ext === 'glb' || ext === 'csv' || ext === 'png'
    ? ext
    : ext === 'jpg' || ext === 'jpeg'
      ? 'jpeg'
      : null;
};

/**
 * The edited model's files as form entries (#244): clean, in tree order, the texture names as labels. A texture
 * node's name is its label (often without an extension), so its type falls back to an image; the model file to its
 * extension (GLB when unknown). `areasOf` gives the areas of a stored CSV (from the detail's `csvContent`),
 * `fileNameOf` the name a stored texture was uploaded with.
 */
export function storedEntries(
  root: StoredFileNode | null | undefined,
  areasOf?: (csvId: string) => number | undefined,
  fileNameOf?: (textureFileId: string) => string | undefined,
) {
  const out: FileEntry[] = [];
  const walk = (node: StoredFileNode, parentKey?: string) => {
    if (!node.id || !node.senseType) return;
    const role = node.senseType;
    const name = node.name ?? node.id;
    const byName = extensionType(name);
    const type =
      role === 'MODEL'
        ? byName === 'obj' || byName === 'glb'
          ? byName
          : 'glb'
        : role === 'CSV_FILE'
          ? 'csv'
          : byName === 'jpeg' || byName === 'png'
            ? byName
            : 'png';
    const key = `stored-${node.id}`;
    const areas = role === 'CSV_FILE' ? areasOf?.(node.id) : undefined;
    out.push({
      key,
      file: { name, size: node.size ?? 0, slice: () => new Blob() },
      check: { type, errors: [], warnings: [], ...(areas === undefined ? {} : { areas }) },
      status: 'clean',
      progress: 100,
      uploadId: node.id,
      idempotencyKey: key,
      label: name,
      stored: {
        role,
        ...(parentKey ? { parentKey } : {}),
        ...(fileNameOf?.(node.id) ? { fileName: fileNameOf(node.id)! } : {}),
      },
    });
    for (const child of node.relatedFiles ?? []) walk(child, key);
  };
  if (root) walk(root);
  return out;
}

/**
 * The entries after a save that stored `tree`, built from the `sent` entries, with whatever the author did meanwhile:
 * the sent files are stored ones now, and a file the save released never comes back.
 */
export function afterSave(entries: readonly FileEntry[], sent: readonly FileEntry[], tree: InputFileDesc): FileEntry[] {
  const places = new Map<string, { role: FileSenseType; parent?: string }>();
  const walk = (node: InputFileDesc, parent?: string) => {
    places.set(node.uploadId, { role: node.fileSenseType, ...(parent ? { parent } : {}) });
    for (const child of node.relatedFiles ?? []) walk(child, node.uploadId);
  };
  walk(tree);
  // As `storedMode` reads it from the saved model: textures and no main one is a GLB that keeps its own.
  const roles = (tree.relatedFiles ?? []).map((node) => node.fileSenseType);
  const restoreMode: GlbTextureMode =
    roles.includes('OTHER_TEXTURE') && !roles.includes('MAIN_TEXTURE') ? 'additional' : 'undecided';
  const saved = new Map<string, FileEntry>();
  for (const entry of sent) {
    const place = entry.uploadId ? places.get(entry.uploadId) : undefined;
    if (!place) continue;
    const { replaced: _replaced, standsFor: _standsFor, csvOf: _csvOf, tookOver: _tookOver, ...kept } = entry;
    const parentKey = sent.find((e) => e.uploadId === place.parent)?.key;
    const fileName = entry.stored ? entry.stored.fileName : entry.file.name;
    saved.set(entry.uploadId!, {
      ...kept,
      ...(place.role === 'MODEL' ? { restoreMode } : {}),
      stored: {
        role: place.role,
        ...(parentKey ? { parentKey } : {}),
        ...(fileName ? { fileName } : {}),
        ...(!entry.stored || entry.stored.local ? { local: true } : {}),
      },
    });
  }
  const lineage = (e: FileEntry) => [...(e.standsFor ?? []), ...(e.replaced?.uploadId ? [e.replaced.uploadId] : [])];
  /** The sent picture that took the place of the one with this key. */
  const successorOf = (key: string) => sent.find((e) => saved.has(e.uploadId!) && e.replaced?.key === key)?.key;
  /** The stored entry of an upload, or of the one that took its place in this save. */
  const now = (id: string) =>
    saved.get(id) ?? saved.get(sent.find((e) => saved.has(e.uploadId!) && lineage(e).includes(id))?.uploadId ?? '');
  return entries.flatMap((entry) => {
    const own = entry.uploadId ? saved.get(entry.uploadId) : undefined;
    if (own) return [{ ...own, label: entry.label }];
    // A stored file the save did not keep is released: it was brought back by an "Odebrat", which stays.
    if (entry.stored) return [];
    const { replaced: _replaced, ...added } = entry;
    const back = lineage(entry).map(now).find(Boolean);
    const csvOf = entry.csvOf ? successorOf(entry.csvOf) : undefined;
    return [
      {
        ...added,
        ...(back ? { replaced: back, standsFor: [back.uploadId!, ...(entry.standsFor ?? [])] } : {}),
        ...(csvOf ? { csvOf } : {}),
      },
    ];
  });
}

/** A stored background image (API-only role, NIT-3): kept as it is, never a texture. */
export const isBackground = (entry: Pick<FileEntry, 'stored'>) => entry.stored?.role === 'BACKGROUND_IMAGE';
const isTexture = (entry: FileEntry) => usable(entry) && isImage(entry) && !isBackground(entry);

const storedMain = (entry: FileEntry) => entry.stored?.role === 'MAIN_TEXTURE';

/** The entry that holds the stored main texture's place: that texture, or the file replacing it. */
const mainHolder = (entries: readonly FileEntry[]) =>
  entries.find((e) => storedMain(e) || (e.replaced && storedMain(e.replaced)));

/**
 * The main texture before the teacher chooses: the stored main texture or the picture replacing it, else the first
 * usable image (FILE-012). None while that replacement did not get through (MOD-044): no other image moves up, so it
 * brings no finding about one.
 */
export const defaultMainKey = (entries: readonly FileEntry[]): string | null => {
  const holder = mainHolder(entries);
  if (holder) return failed(holder) ? null : holder.key;
  return entries.find(isTexture)?.key ?? null;
};

/**
 * The main texture the tree uses: none while a GLB keeps its own texture (`additional`, every image is an other
 * texture – DEVCR MAJOR-1), else the teacher's choice when it is still a texture, else {@link defaultMainKey}.
 */
export function mainKeyFor(entries: readonly FileEntry[], choice: string | null, mode: GlbTextureMode): string | null {
  if (mode === 'additional') return null;
  const chosen = entries.find(
    (e) =>
      (e.key === choice || (choice !== null && e.tookPlaceOf?.includes(choice))) &&
      isTexture(e) &&
      !(e.replaced && failed(e)),
  );
  return chosen ? chosen.key : defaultMainKey(entries);
}

/**
 * The GLB-texture mode an edit starts in (DEVCR MAJOR-1): a stored GLB with textures but no main texture keeps its own
 * texture ("Ponechat vlastní texturu" when it was uploaded) – `additional`; anything else `undecided` as for a new model.
 */
export function storedMode(root: StoredFileNode | null | undefined): GlbTextureMode {
  if (!root || root.senseType !== 'MODEL' || extensionType(root.name ?? '') === 'obj') return 'undecided';
  const children = root.relatedFiles ?? [];
  const textures = children.filter((c) => c.senseType === 'MAIN_TEXTURE' || c.senseType === 'OTHER_TEXTURE');
  return textures.length > 0 && !textures.some((c) => c.senseType === 'MAIN_TEXTURE') ? 'additional' : 'undecided';
}

/**
 * The tree equals the stored one (same files, roles, names and structure): saving sends no `files` then, so a change
 * of the name or description alone is not a file replacement (MOD-019 preview, processing) – #244.
 */
export function sameAsStored(tree: InputFileDesc | null, stored: StoredFileNode | null | undefined): boolean {
  return sameStoredFiles(tree && toStoredShape(tree), stored);
}

const toStoredShape = (n: InputFileDesc): StoredFileNode => ({
  id: n.uploadId,
  name: n.name ?? null,
  senseType: n.fileSenseType,
  relatedFiles: (n.relatedFiles ?? []).map(toStoredShape),
});

/** The same files under the same roles and names, whatever their sizes and other details. */
export function sameStoredFiles(a: StoredFileNode | null | undefined, b: StoredFileNode | null | undefined): boolean {
  const canonical = (node: { id: string; name: string | null; role: string; children: unknown[] }): string =>
    JSON.stringify(node);
  // Background images are kept after the textures (their place among siblings carries no meaning).
  const backgroundsLast = <T>(nodes: readonly T[], role: (n: T) => string | undefined) => [
    ...nodes.filter((n) => role(n) !== 'BACKGROUND_IMAGE'),
    ...nodes.filter((n) => role(n) === 'BACKGROUND_IMAGE'),
  ];
  const fromStored = (n: StoredFileNode): Parameters<typeof canonical>[0] => ({
    id: n.id ?? '',
    // The server keeps names in one Unicode form; a file picked on a Mac may have another.
    name: n.name?.normalize('NFC') ?? null,
    role: n.senseType ?? '',
    children: backgroundsLast(n.relatedFiles ?? [], (c) => c.senseType).map(fromStored),
  });
  if (!a || !b) return !a && !b;
  return canonical(fromStored(a)) === canonical(fromStored(b));
}

/** What to do with dropped images when the GLB carries its own textures (board MStavy2). */
export type GlbTextureMode = 'undecided' | 'replace' | 'additional';

const isModel = (entry: Pick<FileEntry, 'check'>) => entry.check.type === 'glb' || entry.check.type === 'obj';
const isImage = (entry: Pick<FileEntry, 'check'>) => entry.check.type === 'jpeg' || entry.check.type === 'png';
const usable = (entry: FileEntry) => entry.status !== 'invalid';

export const modelEntry = (entries: readonly FileEntry[]) => entries.find((e) => usable(e) && isModel(e));

export type Conflict =
  /** A second model file: replace the current one or keep it (FILE-013: exactly one). */
  | { kind: 'second-model'; existing: FileEntry }
  /** A file of the same name is already there, or a stored texture that a picture of that name would be listed as. */
  | { kind: 'duplicate'; existing: FileEntry }
  /** Images next to a GLB that has its own textures: add them as other textures, or replace the embedded one. */
  | { kind: 'glb-textures'; model: FileEntry; embedded: number };

/** The conflict a newly checked file causes with the files already in the form, if any. */
export function conflictFor(
  entries: readonly FileEntry[],
  candidate: Pick<FileEntry, 'check' | 'file'>,
  mode: GlbTextureMode,
): Conflict | undefined {
  if (candidate.check.errors.length > 0) return undefined;
  const model = modelEntry(entries);
  if (isModel(candidate) && model) return { kind: 'second-model', existing: model };
  const name = comparable(candidate.file.name);
  // A stored texture is known by its name for students, which may have no extension: a picture of that name too. An
  // areas file kept with a texture is also replaced by one named after the texture.
  const base = comparable(defaultLabel(name));
  const paired = (e: FileEntry) => {
    const texture = keptWith(entries, e);
    return e.check.type === 'csv' && !!texture && comparable(pairBase(texture)) === base;
  };
  // A renamed stored texture is also known by the name it was uploaded with, when that names one picture only.
  const uploadedAs = entries.filter(
    (e) => e.stored?.fileName && isTexture(e) && comparable(defaultLabel(e.stored.fileName)) === base,
  );
  const same =
    entries.find((e) => usable(e) && comparable(e.file.name) === name) ??
    (isImage(candidate) ? entries.find((e) => e.stored && isTexture(e) && comparable(e.label) === base) : undefined) ??
    (isImage(candidate) && uploadedAs.length === 1 ? uploadedAs[0] : undefined) ??
    (candidate.check.type === 'csv' ? entries.find((e) => usable(e) && paired(e)) : undefined);
  if (same) return { kind: 'duplicate', existing: same };
  if (mode !== 'undecided') return undefined;
  if (isImage(candidate) && model?.check.type === 'glb' && (model.check.embeddedTextures ?? 0) > 0)
    return { kind: 'glb-textures', model, embedded: model.check.embeddedTextures ?? 0 };
  return undefined;
}

/** A file still on its way: it may yet become part of the model. */
const onItsWay = (entry: FileEntry) =>
  entry.status === 'uploading' || entry.status === 'checking' || entry.status === 'interrupted';

/**
 * What the preview shows (#795): the checked files and, in the place of a file whose successor (or own new upload) is
 * on its way, the checked one shown until now (`before`). Never a file that is not checked, or refused.
 */
export function previewFiles(entries: readonly FileEntry[], before: readonly FileEntry[]): FileEntry[] {
  return entries.flatMap((entry) => {
    if (entry.status === 'clean') return [entry];
    if (!onItsWay(entry)) return [];
    const held =
      before.find((e) => e.key === entry.key) ?? before.find((e) => entry.standsFor?.includes(e.uploadId ?? ''));
    return held ? [held] : [];
  });
}

/**
 * The preview's {@link previewFiles}, with the answers that go with them: a model shown in place of its successor keeps
 * the mode it was shown in (`beforeMode`); the teacher's main texture while it is among them.
 */
export function previewOf(
  entries: readonly FileEntry[],
  before: readonly FileEntry[],
  beforeMode: GlbTextureMode,
  mainChoice: string | null,
  mode: GlbTextureMode,
): { entries: FileEntry[]; mode: GlbTextureMode; mainKey: string | null } {
  const files = previewFiles(entries, before);
  const model = modelEntry(files);
  // Not among the entries: it is held for one still on its way, whose answer is not about it (#805).
  const held = model && !entries.includes(model) ? beforeMode : mode;
  return { entries: files, mode: held, mainKey: mainKeyFor(files, mainChoice, held) };
}

/** The viewer's id of a texture: it holds through a replacement, a save (#805) and another upload of the file. */
export function textureViewId(entries: readonly FileEntry[], uploadId: string): string {
  const entry = entries.find((e) => e.uploadId === uploadId);
  return entry?.tookPlaceOf?.at(-1) ?? entry?.key ?? uploadId;
}

/**
 * The name a file is paired by (FILE-012, by base name). A stored texture is named by its label and a stored CSV stays
 * with its stored texture (#244): both get a pairing name from the texture's label; a new CSV named after that label
 * pairs too.
 */
function pairName(entries: readonly FileEntry[], e: FileEntry): string {
  if (e.stored && isImage(e)) return `${e.label}.png`;
  if (e.check.type === 'csv') {
    const texture = keptWith(entries, e);
    if (texture) return `${pairBase(texture)}.csv`;
  }
  return e.file.name;
}

/** Whether an areas file for `texture` stands in the form outside the tree: refused, or still on its way. */
const hasAreasFile = (entries: readonly FileEntry[], texture: FileEntry) =>
  entries.some(
    (e) =>
      // A clean one is in the tree, with its own texture.
      e.status !== 'clean' &&
      // By its name too: of a refused file the content may not say what it is.
      (e.check.type === 'csv' || extensionType(e.file.name) === 'csv') &&
      baseName(pairName(entries, e)) === baseName(pairName(entries, texture)),
  );

/**
 * The tree for createModel / updateModel from the clean files, in the order they were added (the first image is the
 * main texture, FILE-012). With `additional` (GLB keeps its own textures) every image is an other texture and the
 * model's embedded texture stays its look.
 */
export function buildTree(
  entries: readonly FileEntry[],
  mode: GlbTextureMode,
  mainKey: string | null = null,
): { tree: InputFileDesc | null; unplaced: { key: string; reason: UnplacedReason }[] } {
  const allClean = entries.filter((e) => e.status === 'clean' && e.uploadId && e.check.type);
  // NIT-3: stored background images keep their role; they never go through texture assembly.
  const backgrounds = allClean.filter(isBackground);
  const usableClean = allClean.filter((e) => !isBackground(e));
  // #241: the chosen main texture heads the images (FILE-012: the first image is the main one).
  const main = usableClean.find((e) => e.key === mainKey && isImage(e));
  const clean = main ? [main, ...usableClean.filter((e) => e !== main)] : usableClean;
  const keyOf = new Map(clean.map((e) => [e.uploadId!, e.key]));
  const labelOf = new Map(clean.map((e) => [e.uploadId!, e.label]));
  const nameOf = new Map(clean.map((e) => [e.uploadId!, e.file.name]));
  const glbOwn = mode === 'additional' && modelEntry(clean)?.check.type === 'glb';
  // With the GLB's own texture kept, no image is the main texture: a placeholder heads the list for assembleFileTree
  // and is dropped from its result, so CSV pairing (no areas on the main texture) treats every image alike.
  const placeholder = '\u0000main';
  const files = clean.map((e) => ({ uploadId: e.uploadId!, fileName: pairName(entries, e), fileType: e.check.type! }));
  const firstImage = files.findIndex((f) => f.fileType === 'jpeg' || f.fileType === 'png');
  // The same while the stored main texture's replacement did not get through (MOD-044).
  const holder = mainHolder(entries);
  const noMain = glbOwn || (!main && !!holder && failed(holder));
  if (noMain && firstImage >= 0)
    files.splice(firstImage, 0, { uploadId: placeholder, fileName: placeholder, fileType: 'png' });
  const { tree, unplaced } = assembleFileTree(files);
  const named = (node: InputFileDesc): InputFileDesc => ({
    ...node,
    name:
      node.fileSenseType === 'MAIN_TEXTURE' || node.fileSenseType === 'OTHER_TEXTURE'
        ? (labelOf.get(node.uploadId) ?? node.name)
        : (nameOf.get(node.uploadId) ?? node.name),
    relatedFiles: (node.relatedFiles ?? []).filter((child) => child.uploadId !== placeholder).map(named),
  });
  const withBackgrounds = (root: InputFileDesc): InputFileDesc => ({
    ...root,
    relatedFiles: [
      ...(root.relatedFiles ?? []),
      ...backgrounds.map((e) => ({
        uploadId: e.uploadId!,
        name: e.file.name,
        fileSenseType: 'BACKGROUND_IMAGE' as const,
        relatedFiles: [],
      })),
    ],
  });
  return {
    tree: tree ? withBackgrounds(named(tree)) : null,
    unplaced: unplaced
      .filter((u) => u.uploadId !== placeholder)
      .map((u) => ({ key: keyOf.get(u.uploadId) ?? u.uploadId, reason: u.reason })),
  };
}

/** The tree in the generated client's (mutable) shape for createModel / updateModel. */
export interface ApiFileNode {
  uploadId: string;
  name?: string | null;
  fileSenseType: InputFileDesc['fileSenseType'];
  relatedFiles?: ApiFileNode[];
  replacesUploadId?: string;
}

export const toApiTree = (node: InputFileDesc): ApiFileNode => ({
  uploadId: node.uploadId,
  ...(node.name === undefined ? {} : { name: node.name }),
  fileSenseType: node.fileSenseType,
  relatedFiles: (node.relatedFiles ?? []).map(toApiTree),
  ...(node.replacesUploadId === undefined ? {} : { replacesUploadId: node.replacesUploadId }),
});

const isTextureRole = (role: FileSenseType | undefined) => role === 'MAIN_TEXTURE' || role === 'OTHER_TEXTURE';

/**
 * `tree` as sent over the `stored` one: each new picture names the stored texture it stands in for, so the server keeps
 * that texture's id whatever the two files are called (MOD-029).
 */
export function withReplacements(
  tree: InputFileDesc,
  entries: readonly FileEntry[],
  stored: StoredFileNode | null | undefined,
): InputFileDesc {
  const current = new Set((stored?.relatedFiles ?? []).filter((n) => isTextureRole(n.senseType)).map((n) => n.id));
  const kept = new Set(uploadIdsOf(tree));
  const taken = new Set<string>();
  return {
    ...tree,
    relatedFiles: (tree.relatedFiles ?? []).map((node) => {
      if (!isTextureRole(node.fileSenseType) || current.has(node.uploadId)) return node;
      const entry = entries.find((e) => e.uploadId === node.uploadId);
      const target = entry?.standsFor?.find((id) => current.has(id) && !kept.has(id) && !taken.has(id));
      if (target === undefined) return node;
      taken.add(target);
      return { ...node, replacesUploadId: target };
    }),
  };
}

/** A sent tree as the model holds it once stored: a file keeps its upload's id (#525). */
export const toStoredTree = (node: ApiFileNode): ModelFile => ({
  id: node.uploadId,
  name: node.name ?? null,
  senseType: node.fileSenseType,
  relatedFiles: (node.relatedFiles ?? []).map(toStoredTree),
});

/** One line of the Kontrola panel: a finding with the file it is about (for "Přejít na soubor"). */
export interface FormFinding extends FileFinding {
  readonly fileKey?: string;
  readonly fileName?: string;
}

export interface FormState {
  readonly name: string;
  readonly entries: readonly FileEntry[];
  readonly mode: GlbTextureMode;
  /** Edit form: the model already has files (now entries themselves, #244; kept for callers). */
  readonly hasStoredFiles: boolean;
  /** The texture the teacher chose as the main one (#241); default the first image. */
  readonly mainKey?: string | null;
  /** Warnings of the #43 colour check (texture mask against its areas CSV), computed in a worker. */
  readonly colorFindings?: readonly FormFinding[];
  /** The origin of the work as typed (MOD-052); absent = not judged. */
  readonly origin?: { readonly author: string; readonly license: string };
  /** Picked files whose check in the browser has not ended. */
  readonly picked?: readonly { readonly key: string; readonly file: PickedFile }[];
}

/**
 * What the Kontrola panel lists (#46, mishappfrontend#75: the form says what is missing). Errors keep the model from
 * being saved; warnings do not, but publishing asks about them first ("Publikovat model s upozorněními?").
 */
export function formFindings({
  name,
  entries,
  mode,
  hasStoredFiles,
  colorFindings = [],
  mainKey = null,
  picked = [],
  origin,
}: FormState): {
  errors: FormFinding[];
  warnings: FormFinding[];
  pending: number;
} {
  const errors: FormFinding[] = [];
  const warnings: FormFinding[] = [];
  const about = (entry: FileEntry) => ({ fileKey: entry.key, fileName: entry.file.name });
  if (name.trim() === '') errors.push({ code: 'FORM_NAME_MISSING', severity: 'error' });
  const live = entries.filter(usable);
  // #244: the stored files are entries too, so a model needs a model file among them – stored or new.
  void hasStoredFiles;
  // A picked file not yet read may be the model.
  if (!modelEntry(live) && picked.length === 0) errors.push({ code: 'FORM_MODEL_MISSING', severity: 'error' });
  let pending = picked.length;
  for (const { key, file } of picked)
    errors.push({ code: 'FILE_CHECKING', severity: 'error', fileKey: key, fileName: file.name });
  for (const entry of entries) {
    if (entry.status === 'invalid')
      for (const finding of entry.check.errors) errors.push({ ...finding, ...about(entry) });
    else if (entry.status === 'uploading' || entry.status === 'checking') {
      pending++;
      errors.push({
        code: entry.status === 'uploading' ? 'FILE_UPLOADING' : 'FILE_CHECKING',
        severity: 'error',
        ...about(entry),
      });
    } else if (entry.status === 'blocked') errors.push({ code: 'FILE_BLOCKED', severity: 'error', ...about(entry) });
    else if (entry.status === 'rejected' || entry.status === 'interrupted')
      errors.push({
        code: entry.status === 'rejected' ? 'FILE_REJECTED' : 'FILE_INTERRUPTED',
        severity: 'error',
        ...about(entry),
      });
    if (entry.status !== 'invalid')
      for (const finding of entry.check.warnings) warnings.push({ ...finding, ...about(entry) });
  }
  // What depends on other files is judged once none is on its way: the missing one may be the one still coming.
  if (pending > 0) return { errors, warnings, pending };
  const { tree, unplaced } = buildTree(entries, mode, mainKey);
  for (const { key, reason } of unplaced) {
    const entry = entries.find((e) => e.key === key);
    errors.push({ code: `UNPLACED_${reason}`, severity: 'error', ...(entry ? about(entry) : {}) });
  }
  // FILE-011: areas come from the other textures' CSV; one without it has no areas to pick (board MNahrani).
  for (const node of tree?.relatedFiles ?? [])
    if (node.fileSenseType === 'OTHER_TEXTURE' && (node.relatedFiles ?? []).length === 0) {
      const entry = entries.find((e) => e.uploadId === node.uploadId);
      // A refused or unfinished areas file of this texture says so itself.
      if (entry && !hasAreasFile(entries, entry))
        warnings.push({
          code: 'TEXTURE_WITHOUT_AREAS',
          severity: 'warning',
          params: { texture: entry.label },
          ...about(entry),
        });
    }
  warnings.push(...colorFindings);
  // MOD-052: publishing asks when the author of the work or the licence is not said; a source is not always there.
  // An empty form is not warned about yet.
  if (origin && modelEntry(live) && (origin.author.trim() === '' || origin.license.trim() === ''))
    warnings.push({
      code: 'ORIGIN_MISSING',
      severity: 'warning',
      // Which field "Přejít" goes to: the author first when both are missing.
      params: { field: origin.author.trim() === '' ? 'author' : 'licence' },
    });
  return { errors, warnings, pending };
}

/** Default student-facing name of a texture: its file name without the extension. */
export const defaultLabel = (fileName: string) => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
};
