// Where an added file belongs among the files of the form: what it takes the place of, what it takes over from it and
// where it stands. Data in, data out; useUploads applies it.
import { takingOver, textureOf, type Conflict, type FileEntry, type GlbTextureMode } from './files';

/** How the teacher answered a conflict dialog. */
export type ConflictAnswer = 'replace' | 'keep' | 'additional';

export interface PlacementInput {
  /** The files of the form when the question, if there was one, has been answered. */
  entries: readonly FileEntry[];
  /** The added file, checked in the browser. */
  candidate: FileEntry;
  /** The failed files of its name, which give way without a question (failedNamesakes). */
  spent: readonly FileEntry[];
  /** What was asked about (conflictFor of the other files), and the answer. */
  found: Conflict | null | undefined;
  choice: ConflictAnswer | undefined;
  mode: GlbTextureMode;
}

/** What is there stays and the added file does not go in; `keep` is the row that stays. */
export interface Kept {
  keep: string;
}

export interface Placed {
  candidate: FileEntry;
  /** Its index once `removed` are gone; Infinity: at the end. */
  at: number;
  /** The keys of the files it takes the place of, in the order they are taken out. */
  removed: readonly string[];
  /** The answer about a GLB's own textures, in force before the files are taken out. */
  mode?: GlbTextureMode;
  /** The answer in force once they are: taking a model file out asks a new one afresh. */
  modeAfter?: GlbTextureMode;
}

/** `candidate` in the place of `existing`: what it takes over from the file it replaces. */
function replacing(
  candidate: FileEntry,
  { kind, existing }: Exclude<Conflict, { kind: 'glb-textures' }>,
  mode: GlbTextureMode,
): FileEntry {
  // A stored model takes along the mode "Odebrat" is to bring back.
  const stored = existing.stored
    ? kind === 'second-model'
      ? { ...existing, restoreMode: mode }
      : existing
    : existing.replaced;
  const { uploadId, standsFor = [] } = existing;
  const next: FileEntry = {
    ...candidate,
    ...(stored ? { replaced: stored } : {}),
    standsFor: uploadId ? [uploadId, ...standsFor] : standsFor,
    tookPlaceOf: [existing.key, ...(existing.tookPlaceOf ?? []), ...(candidate.tookPlaceOf ?? [])],
  };
  // The answer in force; one given earlier holds while there is nothing to ask about.
  if (kind === 'second-model') return { ...next, answer: mode === 'undecided' ? existing.answer : mode };
  const { type } = next.check;
  // The replacement keeps the name for students; the areas file follows it (`replaced`).
  if (type === 'png' || type === 'jpeg') return { ...next, label: existing.label };
  const texture = type === 'csv' ? textureOf(existing) : undefined;
  return texture ? { ...next, csvOf: texture } : next;
}

/** `candidate` in the place of the failed file `old` of its name (MOD-044). */
function correcting(candidate: FileEntry, old: FileEntry, mode: GlbTextureMode): FileEntry {
  const next = takingOver(candidate, old);
  // The answer about a GLB's own texture holds for the corrected model file too.
  // By the name: an empty or unreadable file says no type, and the answer goes on to the next try.
  const isModel = /\.(glb|obj)$/i.test(candidate.file.name);
  return isModel && mode !== 'undecided' ? { ...next, answer: mode } : next;
}

/** A model file with a texture of its own keeps the answer given before (#805). */
const answerOf = ({ answer, check }: FileEntry) =>
  answer && check.type === 'glb' && (check.embeddedTextures ?? 0) > 0 ? answer : undefined;

export function resolvePlacement(input: PlacementInput): Kept | Placed {
  const { entries, spent, found, choice, mode } = input;
  // Keeping what is there, also by closing the question (#827): the new file is not added.
  if (found && choice === 'keep') return { keep: (found.kind === 'glb-textures' ? found.model : found.existing).key };
  let { candidate } = input;
  // A replacement takes its predecessor's place: the first picture is the main texture, so the order matters.
  let at = Infinity;
  const old = spent[0];
  if (old) {
    at = entries.findIndex((e) => e.key === old.key);
    candidate = correcting(candidate, old, mode);
  }
  const removed = spent.map((one) => one.key);
  const placed = (more: Partial<Placed> = {}): Placed => {
    const modeAfter = answerOf(candidate);
    return { candidate, at, removed, ...(modeAfter ? { modeAfter } : {}), ...more };
  };
  if (!found) return placed();
  if (found.kind === 'glb-textures') return placed({ mode: choice === 'additional' ? 'additional' : 'replace' });
  const others = entries.filter((e) => !spent.some((one) => one.key === e.key));
  at = others.findIndex((e) => e.key === found.existing.key);
  candidate = replacing(candidate, found, mode);
  removed.unshift(found.existing.key);
  return placed();
}
