// Format of the documentation (M2-13, R37): a manifest (`/docs/index.json`) with one entry per topic and one static
// JSON file per written guide (`/docs/<id>.json`, blocks of @mish/content rendered by its reader). Images are files
// under `/docs/img/` with a required `alt`; a data URL is not part of the format. Roles follow the DOC rules.
import type { ContentBlock } from '@mish/content';

/**
 * `account` (M2-14c): the profile, the roles and the owner change, which belong to no content area. `course` (#488):
 * courses, groups and joining with a code.
 */
export const docsAreas = ['chapter', 'course', 'model', 'quiz', 'account'] as const;
export type DocsArea = (typeof docsAreas)[number];
export const docsRoles = ['student', 'teacher', 'admin'] as const;
export type DocsRole = (typeof docsRoles)[number];

/** One topic of the manifest. A `planned` topic has no file yet (it is the TODO list of the guides to write). */
export interface DocsEntry {
  id: string;
  title: string;
  area: DocsArea;
  /** Who sees the guide (DOC-002/003): empty = everyone, otherwise any of these roles. */
  roles: string[];
  summary: string;
  status: 'ready' | 'planned';
  /** Ids of related guides; the page falls back to the guides of the same area. */
  related?: string[];
}

export interface DocsGuide {
  id: string;
  title: string;
  area: DocsArea;
  roles: string[];
  blocks: ContentBlock[];
}

export const DOCS_BASE = '/docs';
export const imageUrl = (file: string) => `${DOCS_BASE}/img/${file}`;
/** Where `ContentView` may load images from: the guide images of this release, nothing else. */
const IMAGE_FILE = /^\/docs\/img\/[a-z0-9][a-z0-9-]*\.webp$/;
export const isDocsImage = (url: string): boolean => IMAGE_FILE.test(url);
/**
 * Images of a role guide (M2-14a): served by the API after the role check (docs/api/docs.yaml), never a static file.
 * The page fetches them with the token and shows `blob:` URLs.
 */
export const ROLE_IMAGE_BASE = '/api/docs/images/';
const ROLE_IMAGE_FILE = /^\/api\/docs\/images\/[a-z0-9][a-z0-9-]*\.webp$/;
export const isRoleDocsImage = (url: string): boolean => ROLE_IMAGE_FILE.test(url);

/** `ROLE_TEACHER` and `teacher` are one role, `ADMINISTRATOR` is `ADMIN` (DOC-003, DOC-004). */
export function normalizeRole(role: string): string {
  const base = role.replace(/^ROLE_/i, '').toLowerCase();
  return base === 'administrator' ? 'admin' : base;
}

/** May a user with `userRoles` see a guide with `roles` (DOC-002: no roles = public, DOC-003: any common role). */
export function mayRead(roles: readonly string[] | null | undefined, userRoles: readonly string[]): boolean {
  if (!roles || roles.length === 0) return true;
  const own = new Set(userRoles.map(normalizeRole));
  return roles.some((role) => own.has(normalizeRole(role)));
}

/** The topics a user sees in the overview: written ones they may read; an entry without an id is ignored (DOC-001). */
export function visibleEntries(entries: readonly DocsEntry[], userRoles: readonly string[]): DocsEntry[] {
  return entries.filter((entry) => !!entry?.id && entry.status === 'ready' && mayRead(entry.roles, userRoles));
}

/**
 * Lower case without diacritics, so "kapitolu" finds "Kapitolu" and "najit" finds "najít", and without the invisible
 * characters of pasted text (listed in packages too; tools/guards/tests/invisible-characters.test.ts keeps them equal).
 */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu, '')
    .toLowerCase();

/** Endings of Czech nouns and adjectives (folded): what changes from one form of a word to another. */
const ENDING = /(?:ami|emi|ymi|imi|ach|ech|ich|ych|eho|emu|ou|am|em|um|ym|im|[aeiouy])$/;
/** A word shorter than this, or a stem, says too little to be cut. */
const MIN_STEM = 3;
/** The longest ending a found word may carry after the stem. */
const MAX_ENDING = 3;

/**
 * A word of the query is in the text as typed, or as another form of it: its stem starts a word of the text that is not
 * much longer („skupinu“ finds „skupiny“ and „skupinách“, not „skupování“).
 */
export function hasWord(haystack: string, words: readonly string[], word: string): boolean {
  if (haystack.includes(word)) return true;
  const stem = word.replace(ENDING, '');
  if (stem === word || stem.length < MIN_STEM) return false;
  return words.some((other) => other.startsWith(stem) && other.length <= stem.length + MAX_ENDING);
}

/** A searched word this long may also differ at its very end in more than an ending („spolupráce“, „spolupracovníci“). */
const LONG_WORD = 7;
/** What of a long word is compared at least, and how much of its end is left out at most. */
const LOOSE_STEM = 6;
const LOOSE_END = 2;
/** From this length a letter more is left out („studentovi“, „studenta“). */
const VERY_LONG_WORD = 9;

/** How a word of the query is in the text: `close` (as `hasWord`), `loose` (a long word without its end) or not. */
export function matchWord(haystack: string, words: readonly string[], word: string): 'close' | 'loose' | null {
  if (hasWord(haystack, words, word)) return 'close';
  if (word.length < LONG_WORD) return null;
  const stem = word.slice(0, Math.max(LOOSE_STEM, word.length - LOOSE_END - (word.length >= VERY_LONG_WORD ? 1 : 0)));
  return words.some((other) => other.startsWith(stem)) ? 'loose' : null;
}

export function matchesQuery(entry: Pick<DocsEntry, 'title' | 'summary'>, query: string): boolean {
  const haystack = fold(`${entry.title} ${entry.summary}`);
  const words = haystack.split(/[^\p{L}\p{N}]+/u);
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => matchWord(haystack, words, word) !== null);
}

/** Previous and next guide in the manifest order among the ones the user sees; related = explicit, else same area. */
export function neighbours(visible: readonly DocsEntry[], id: string) {
  const index = visible.findIndex((entry) => entry.id === id);
  const current = visible[index];
  const related = current
    ? visible.filter(
        (entry) =>
          entry.id !== id && (current.related ? current.related.includes(entry.id) : entry.area === current.area),
      )
    : [];
  return { previous: visible[index - 1], next: visible[index + 1], related };
}

const BLOCK_TYPES = new Set(['paragraph', 'header', 'list', 'quote', 'table', 'code', 'image']);
const ID = /^[a-z][a-z0-9-]*$/;

/**
 * Everything wrong with a guide file or manifest (the schema check of the format; empty = valid). A public guide
 * (a static file) shows images under /docs/img/; a role guide (the API store) under /api/docs/images/.
 */
export function guideProblems(guide: unknown, isImage: (url: string) => boolean = isDocsImage): string[] {
  const problems: string[] = [];
  const g = guide as Partial<DocsGuide> | null;
  if (typeof g !== 'object' || g === null) return ['not an object'];
  if (typeof g.id !== 'string' || !ID.test(g.id)) problems.push('id');
  if (typeof g.title !== 'string' || g.title.trim() === '') problems.push('title');
  if (!(docsAreas as readonly string[]).includes(g.area as string)) problems.push('area');
  if (
    !Array.isArray(g.roles) ||
    g.roles.some((r) => !(docsRoles as readonly string[]).includes(normalizeRole(String(r))))
  )
    problems.push('roles');
  if (!Array.isArray(g.blocks) || g.blocks.length === 0) return [...problems, 'blocks'];
  g.blocks.forEach((block, i) => {
    const b = block as { type?: string; id?: string; data?: { file?: { url?: unknown }; alt?: unknown } };
    if (!b || !BLOCK_TYPES.has(b.type ?? '')) problems.push(`blocks[${i}]: type ${String(b?.type)}`);
    else if (b.type === 'image') {
      const url = b.data?.file?.url;
      if (typeof url !== 'string' || !isImage(url))
        problems.push(`blocks[${i}]: image must be a file of the guide's store (no data URL, no other place)`);
      if (typeof b.data?.alt !== 'string' || b.data.alt.trim() === '') problems.push(`blocks[${i}]: image without alt`);
    }
  });
  return problems;
}

export function manifestProblems(entries: unknown): string[] {
  if (!Array.isArray(entries)) return ['manifest is not a list'];
  const problems: string[] = [];
  const ids = new Set<string>();
  entries.forEach((entry: Partial<DocsEntry>, i) => {
    const at = `entries[${i}]`;
    if (typeof entry?.id !== 'string' || !ID.test(entry.id)) problems.push(`${at}: id`);
    else if (ids.has(entry.id)) problems.push(`${at}: duplicate id ${entry.id}`);
    else ids.add(entry.id);
    if (typeof entry?.title !== 'string' || entry.title.trim() === '') problems.push(`${at}: title`);
    if (!(docsAreas as readonly string[]).includes(entry?.area as string)) problems.push(`${at}: area`);
    if (
      !Array.isArray(entry?.roles) ||
      entry.roles.some((r) => !(docsRoles as readonly string[]).includes(normalizeRole(String(r))))
    )
      problems.push(`${at}: roles`);
    if (typeof entry?.summary !== 'string') problems.push(`${at}: summary`);
    if (entry?.status !== 'ready' && entry?.status !== 'planned') problems.push(`${at}: status`);
  });
  return problems;
}

/**
 * The blocks as the page of a guide draws them (#882). The files number their sections from 2; the reader of
 * @mish/content starts level 1 at `h2`, right under the title, so each header goes one level up. The ids stay, so links
 * to a section (the search) still lead there.
 */
export function headingBlocks(blocks: DocsGuide['blocks']): DocsGuide['blocks'] {
  return blocks.map((block) =>
    block.type === 'header'
      ? { ...block, data: { ...block.data, level: Math.max(1, block.data.level - 1) as 1 | 2 | 3 } }
      : block,
  );
}
