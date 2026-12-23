// Stable texture and area ids (ADR 0009 R88, MOD-029…MOD-032). A model's textures and areas get server ids on the
// first upload; a file replacement pairs the new textures and areas with the current ones and keeps their ids, so quiz
// questions (`key.areaId`) and chapter area links (`data-area-id`) survive a recolour, a rename or a new texture file.
//
// - Texture: main ↔ main. Then a new file that says which current file it replaces (`replacesFileId`) takes that
//   texture, main or not. Another texture, in this order, among the ones still unpaired on both sides: (1) the same
//   stored file (`textureFileId`, a kept file whose label may have changed); (2) the same normalized file name of the
//   uploaded or stored file (without the extension); (3) the same normalized label, as a fallback. Each step only when
//   exactly one current and exactly one new texture have the key; otherwise it is new.
// - Area (inside a paired texture only): the same colour keeps the id (a rename); otherwise exactly one remaining
//   current and one remaining new area of the same normalized name keep it (a recolour); otherwise it is new. Ambiguous
//   = new: the safe side, the question shows up for repair instead of silently pointing elsewhere.
// - `areaMapping` (MOD-031): the teacher maps an area the pairing would remove to a NEW area of the same texture, which
//   takes over its id. Nothing else can be overridden.
import { baseName } from './names.js';
import type { Area } from './csv.js';
import type { DerivedTexture, TextureArea, TextureDrafts } from './textures.js';

/** Trimmed, inner spaces collapsed, lower case, without diacritics (NFD without combining marks). */
export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A texture's pairing name: its normalized file name without the extension; null when it has none. */
function textureKey(name: string | null): string | null {
  if (name === null) return null;
  const key = normalizeName(baseName(name));
  return key === '' ? null : key;
}

/** Keys that occur exactly once. */
function unique<T>(list: readonly T[], key: (x: T) => string | null): Map<string, T> {
  const seen = new Map<string, T | null>();
  for (const x of list) {
    const k = key(x);
    if (k === null) continue;
    seen.set(k, seen.has(k) ? null : x);
  }
  const out = new Map<string, T>();
  for (const [k, v] of seen) if (v !== null) out.set(k, v);
  return out;
}

/** What texture pairing reads of a current texture (DerivedTexture) or of a new one (TextureDraft, without `id`). */
export interface TextureKeys {
  /** The label (the tree node's name, the student sees it; the teacher may edit it). */
  readonly name: string | null;
  readonly isPrimary: boolean;
  /** The stored file (absent in old callers: then step 1 does not apply). */
  readonly textureFileId?: string;
  /** The uploaded file's name (absent or null: step 2 does not apply). */
  readonly fileName?: string | null;
  /** Of a new texture: the current texture file it stands in for. */
  readonly replacesFileId?: string;
}

/** For each new texture the id of the current texture it pairs with (MOD-029), or null = a new texture. */
export function matchTextures(
  current: readonly (TextureKeys & { readonly id: string })[],
  next: readonly TextureKeys[],
): (string | null)[] {
  const out: (string | null)[] = next.map(() => null);
  const currentMain = current.filter((t) => t.isPrimary);
  const nextMain = next.filter((t) => t.isPrimary);
  next.forEach((t, i) => {
    if (t.isPrimary && currentMain.length === 1 && nextMain.length === 1) out[i] = currentMain[0]!.id;
  });
  // What the author said: a replaced file, among whatever main ↔ main left unpaired.
  const taken = new Set<string>(out.filter((id): id is string => id !== null));
  const byFile = unique(
    current.filter((t) => !taken.has(t.id)),
    (t) => t.textureFileId ?? null,
  );
  next.forEach((t, i) => {
    const old = out[i] !== null || t.replacesFileId === undefined ? undefined : byFile.get(t.replacesFileId);
    if (old !== undefined && !taken.has(old.id)) {
      out[i] = old.id;
      taken.add(old.id);
    }
  });
  // Other textures: kept file, then file name, then label; each step over what is still unpaired on both sides.
  const steps: ((t: TextureKeys) => string | null)[] = [
    (t) => t.textureFileId ?? null,
    (t) => textureKey(t.fileName ?? null),
    (t) => textureKey(t.name),
  ];
  for (const key of steps) {
    const oldByKey = unique(
      current.filter((t) => !t.isPrimary && !taken.has(t.id)),
      key,
    );
    const newByKey = unique(
      next.filter((t, i) => !t.isPrimary && out[i] === null),
      key,
    );
    next.forEach((t, i) => {
      if (t.isPrimary || out[i] !== null) return;
      const k = key(t);
      const old = k === null || newByKey.get(k) !== t ? undefined : oldByKey.get(k);
      if (old !== undefined) {
        out[i] = old.id;
        taken.add(old.id);
      }
    });
  }
  return out;
}

/** For each new area the id of the current area of the paired texture it keeps (MOD-030), or null = a new area. */
export function matchAreas(current: readonly TextureArea[], next: readonly Area[]): (string | null)[] {
  const out: (string | null)[] = next.map(() => null);
  const taken = new Set<string>();
  // 1. Same colour (colours are unique within a texture: csvAreas keeps the first row of a colour).
  const byColor = unique(current, (a) => a.color.toLowerCase());
  const newByColor = unique(next, (a) => a.color.toLowerCase());
  next.forEach((a, i) => {
    const c = a.color.toLowerCase();
    const old = byColor.get(c);
    if (old !== undefined && newByColor.get(c) === a && !taken.has(old.areaId)) {
      out[i] = old.areaId;
      taken.add(old.areaId);
    }
  });
  // 2. Among what is left on both sides: exactly one area of the same normalized name.
  const restOld = unique(
    current.filter((a) => !taken.has(a.areaId)),
    (a) => normalizeName(a.name),
  );
  const restNew = unique(
    next.filter((_, i) => out[i] === null),
    (a) => normalizeName(a.name),
  );
  next.forEach((a, i) => {
    if (out[i] !== null) return;
    const key = normalizeName(a.name);
    const old = restOld.get(key);
    if (old !== undefined && restNew.get(key) === a) {
      out[i] = old.areaId;
      taken.add(old.areaId);
    }
  });
  return out;
}

/** model.yaml `AreaMapping` (MOD-031). */
export interface AreaMapping {
  readonly fromAreaId: string;
  readonly toColor: string;
}

export type AreaChange = 'color' | 'name' | 'texture';

/** model.yaml `ModelImpact` `relinked` / `removed` / `added` (MOD-032). */
export interface RelinkReport {
  readonly relinked: readonly { readonly textureId: string; readonly areaId: string; readonly changes: AreaChange[] }[];
  readonly removed: readonly { readonly textureId: string; readonly areaId: string; readonly name: string }[];
  readonly added: readonly { readonly textureId: string; readonly color: string; readonly name: string }[];
}

export interface RelinkResult {
  readonly mainTexture: DerivedTexture | null;
  readonly otherTextures: readonly DerivedTexture[];
  readonly hasTextures: boolean;
  readonly report: RelinkReport;
  /** `areaMapping` entries that are not "a removed area → a new area of the same texture" (by index). */
  readonly mappingErrors: readonly { readonly index: number }[];
}

export interface RelinkOptions {
  /** Mints a new id (the server: a random UUID). */
  readonly newId: () => string;
  readonly areaMapping?: readonly AreaMapping[];
}

interface CurrentTextures {
  readonly mainTexture?: DerivedTexture | null;
  readonly otherTextures?: readonly DerivedTexture[] | null;
}

/**
 * The new textures with ids (kept or new), what the replacement relinks, removes and adds, and the invalid mapping
 * entries. `current` null = the first upload: everything is new. Valid mapping entries are applied even when others
 * are invalid; the caller refuses the request when `mappingErrors` is not empty.
 */
export function relinkTextures(
  current: CurrentTextures | null,
  drafts: TextureDrafts,
  opts: RelinkOptions,
): RelinkResult {
  const before = [...(current?.mainTexture == null ? [] : [current.mainTexture]), ...(current?.otherTextures ?? [])];
  const next = [...(drafts.mainTexture === null ? [] : [drafts.mainTexture]), ...drafts.otherTextures];
  const pairs = matchTextures(before, next);
  const byId = new Map(before.map((t) => [t.id, t]));

  // Area pairing per paired texture, before ids are minted (the mapping may still fill gaps).
  const areaIds = next.map((t, i) => {
    const old = pairs[i] === null ? undefined : byId.get(pairs[i]!);
    return old === undefined ? t.areas.map(() => null) : matchAreas(old.areas, t.areas);
  });

  // MOD-031: a removed area of a paired texture → a new area (by colour) of the same texture.
  const mappingErrors: { index: number }[] = [];
  (opts.areaMapping ?? []).forEach((m, index) => {
    const color = typeof m.toColor === 'string' ? m.toColor.toLowerCase() : '';
    const i = pairs.findIndex((id) => id !== null && byId.get(id)!.areas.some((a) => a.areaId === m.fromAreaId));
    const ids = i < 0 ? undefined : areaIds[i]!;
    const target = ids === undefined ? -1 : next[i]!.areas.findIndex((a) => a.color.toLowerCase() === color);
    // `ids` is updated in place, so an area mapped once is no longer removed: a repeat (to any target) is refused here.
    const removed = ids !== undefined && !ids.includes(m.fromAreaId);
    if (ids === undefined || target < 0 || !removed || ids[target] !== null) return void mappingErrors.push({ index });
    ids[target] = m.fromAreaId;
  });

  const relinked: RelinkReport['relinked'][number][] = [];
  const removed: RelinkReport['removed'][number][] = [];
  const added: RelinkReport['added'][number][] = [];
  const result = next.map((t, i): DerivedTexture => {
    const old = pairs[i] === null ? undefined : byId.get(pairs[i]!);
    const id = old?.id ?? opts.newId();
    const areas = t.areas.map((a, j): TextureArea => {
      const kept = areaIds[i]![j] ?? null;
      if (kept === null) {
        if (old !== undefined) added.push({ textureId: id, color: a.color, name: a.name });
        return { areaId: opts.newId(), color: a.color, name: a.name };
      }
      const was = old!.areas.find((x) => x.areaId === kept)!;
      const changes: AreaChange[] = [];
      if (was.color.toLowerCase() !== a.color.toLowerCase()) changes.push('color');
      if (was.name !== a.name) changes.push('name');
      if (old!.textureFileId !== t.textureFileId) changes.push('texture');
      if (changes.length > 0) relinked.push({ textureId: id, areaId: kept, changes });
      return { areaId: kept, color: a.color, name: a.name };
    });
    return {
      id,
      name: t.name,
      textureFileId: t.textureFileId,
      ...(t.fileName == null ? {} : { fileName: t.fileName }),
      modelId: t.modelId,
      isPrimary: t.isPrimary,
      csvContent: t.csvContent,
      areas,
    };
  });
  for (const old of before) {
    const i = pairs.indexOf(old.id);
    const kept = new Set(i < 0 ? [] : areaIds[i]!.filter((x): x is string => x !== null));
    for (const a of old.areas)
      if (!kept.has(a.areaId)) removed.push({ textureId: old.id, areaId: a.areaId, name: a.name });
  }
  const main = drafts.mainTexture === null ? null : result[0]!;
  return {
    mainTexture: main,
    otherTextures: main === null ? result : result.slice(1),
    hasTextures: result.length > 0,
    report: { relinked, removed, added },
    mappingErrors,
  };
}
