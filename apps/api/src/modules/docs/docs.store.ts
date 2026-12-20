// The server-side store of role guides (M2-14a, user decision 30. 11. 2026): guides for some roles only (DOC-003) are
// not public static files of the shell, they ship in the app image (`apps/api/guides/`) and leave it only through
// this module after the matrix check. Read once at startup; a broken store stops the app (like a broken matrix), and
// the shell's guide test checks the same files in CI. Format = the shell's documentation format (M2-13), except
// that images are `/api/docs/images/<file>` and every entry names at least one role.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROLES, type Principal, type Role } from '@mish/service-kit';

export const DOCS_ID = /^[a-z][a-z0-9-]*$/;
/** An image file name of a role guide; nothing else is ever looked up (no paths, no dots but the extension). */
export const DOCS_IMAGE = /^[a-z0-9][a-z0-9-]*\.webp$/;
export const DOCS_IMAGE_URL = '/api/docs/images/';

export interface DocsEntry {
  readonly id: string;
  readonly title: string;
  readonly area: 'chapter' | 'course' | 'model' | 'quiz' | 'account';
  readonly roles: readonly Role[];
  readonly summary: string;
  readonly status: 'ready' | 'planned';
  readonly related?: readonly string[];
}

export interface DocsGuide {
  readonly id: string;
  readonly title: string;
  readonly area: DocsEntry['area'];
  readonly roles: readonly Role[];
  readonly blocks: readonly { readonly id?: string; readonly type: string; readonly data: Record<string, unknown> }[];
}

/** DOC-003: a role guide is for a caller who has any of its roles (roles add up). */
export const mayRead = (roles: readonly Role[], principal: Pick<Principal, 'roles'>): boolean =>
  roles.some((role) => principal.roles.has(role));

/** The default store: `apps/api/guides` (same depth from src/ and dist/, so tests and the image agree). */
export const DEFAULT_GUIDES_DIR = path.resolve(__dirname, '../../../guides');

const isRoles = (roles: unknown): roles is Role[] =>
  Array.isArray(roles) && roles.length > 0 && roles.every((r) => (ROLES as readonly string[]).includes(r as string));

export class DocsStore {
  readonly entries: readonly DocsEntry[];
  private readonly guides = new Map<string, DocsGuide>();
  /** Image file name → the guides that show it (an image is readable when one of them is). */
  private readonly imageGuides = new Map<string, DocsGuide[]>();
  private readonly imagePaths = new Map<string, string>();

  constructor(readonly dir: string) {
    const problems: string[] = [];
    const entries = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as unknown;
    if (!Array.isArray(entries)) throw new Error(`docs store ${dir}: index.json is not a list`);
    const imgDir = path.join(dir, 'img');
    const files = new Set(
      existsSync(imgDir) ? readdirSync(imgDir, { withFileTypes: true }).flatMap((f) => (f.isFile() ? [f.name] : [])) : [],
    );
    for (const [i, raw] of entries.entries()) {
      const entry = raw as Partial<DocsEntry>;
      if (typeof entry.id !== 'string' || !DOCS_ID.test(entry.id)) problems.push(`entries[${i}]: id`);
      else if (!isRoles(entry.roles)) problems.push(`${entry.id}: a role guide needs roles from ${ROLES.join(', ')}`);
      else if (entry.status === 'ready') {
        const guide = JSON.parse(readFileSync(path.join(dir, `${entry.id}.json`), 'utf8')) as DocsGuide;
        if (guide.id !== entry.id || !isRoles(guide.roles) || guide.roles.join() !== entry.roles.join())
          problems.push(`${entry.id}: the guide file must have the id and roles of its entry`);
        for (const block of Array.isArray(guide.blocks) ? guide.blocks : []) {
          if (block.type !== 'image') continue;
          const url = (block.data['file'] as { url?: unknown } | undefined)?.url;
          const name = typeof url === 'string' && url.startsWith(DOCS_IMAGE_URL) ? url.slice(DOCS_IMAGE_URL.length) : '';
          if (!DOCS_IMAGE.test(name) || !files.has(name)) problems.push(`${entry.id}: image ${String(url)}`);
          else this.imageGuides.set(name, [...(this.imageGuides.get(name) ?? []), guide]);
        }
        this.guides.set(entry.id, guide);
      }
    }
    if (problems.length > 0) throw new Error(`docs store ${dir}:\n  ${problems.join('\n  ')}`);
    this.entries = entries as DocsEntry[];
    // Paths come from the directory listing, never from a request.
    for (const name of this.imageGuides.keys()) this.imagePaths.set(name, path.join(dir, 'img', name));
  }

  /** A written guide by its exact id; anything else (planned, unknown, a path) is undefined. */
  guide(id: string): DocsGuide | undefined {
    return DOCS_ID.test(id) ? this.guides.get(id) : undefined;
  }

  /** The guides that show this exact image name, and where the file is; undefined for any other name. */
  image(name: string): { guides: readonly DocsGuide[]; file: string } | undefined {
    const guides = this.imageGuides.get(name);
    const file = this.imagePaths.get(name);
    return guides && file ? { guides, file } : undefined;
  }
}
