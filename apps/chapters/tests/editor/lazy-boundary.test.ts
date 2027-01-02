// Tiptap (the editor library) and the editor page load only on the editor routes (M2-10 Done: the library is not in
// the downloads of /chapters and /chapters/:id; the e2e network test is the live check). Statically: nothing outside
// editor/ imports the editor except App.tsx through a dynamic import(), and inside editor/ only content/ may name the
// library (adapter.ts), and only content/index.ts imports content/ — lazily. The toolbar's menus (@mish/ui/menu, React
// Aria's menu stack) load on the first press only (M3-14): no file of the remote imports them statically, only types.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../../src');
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
);
const read = (f: string) => readFileSync(path.join(src, f), 'utf8');

/** Static imports (`import … from '…'`, `export … from '…'`, a side-effect `import '…'`) of a source; not `import type`. */
const staticImports = (text: string) => [
  ...[...text.matchAll(/^\s*(?:import|export)\s(?!type\s)[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!),
  ...[...text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!),
];

export function boundaryProblems(source: (f: string) => string = read): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const inEditor = file.startsWith(`editor${path.sep}`);
    for (const target of staticImports(source(file))) {
      const resolved = target.startsWith('.') ? path.join(path.dirname(file), target) : target;
      if (!inEditor && resolved.startsWith('editor')) problems.push(`${file} imports ${target} statically`);
      if (target === '@mish/ui/menu')
        problems.push(`${file} imports @mish/ui/menu statically (the toolbar menus load on the first press, M3-14)`);
      if (target === './StudentPreview' || target === './StudentPreview.tsx')
        problems.push(`${file} imports the student preview statically (it loads when the teacher asks for it, #234)`);
      // PV-13: the history, the conflict's differences and "Kapitola už není dostupná" are chunks of their own (the
      // chapters remoteEntry has ~160 B left, and neither the editor's nor the reader's first load may grow).
      // "Kapitola už není dostupná" belongs to the lazy reader chunk only (a reader file), never to the App expose.
      const lazyOnly = ['./VersionsPage', './ConflictDiff', './diff'];
      if (/Unavailable(\.tsx)?$/.test(target) && !file.startsWith(`reader${path.sep}`))
        problems.push(`${file} imports ${target} statically (PV-13: the reader chunk only)`);
      if (lazyOnly.some((name) => target === name || target === `${name}.tsx` || target === `${name}.ts`)) {
        const inLazy = /(?:^|[\\/])(VersionsPage|ConflictDiff)\.tsx$/.test(file);
        if (!(inLazy && (target === './diff' || target === './ConflictDiff')))
          problems.push(`${file} imports ${target} statically (PV-13: lazy only)`);
      }
      if (target.startsWith('@tiptap/') && !file.startsWith(path.join('editor', 'content') + path.sep))
        problems.push(`${file} imports ${target} (Tiptap belongs to editor/content/ only)`);
      // `./content` itself (content/index.ts) is the lazy wrapper; any module inside content/ is the library side.
      const libraryModule = resolved.startsWith(path.join('editor', 'content') + path.sep);
      if (inEditor && libraryModule && !file.startsWith(path.join('editor', 'content') + path.sep))
        problems.push(`${file} imports the editor library module ${target} statically`);
    }
  }
  return problems;
}

describe('the editor loads lazily', () => {
  it('mutant: Tiptap imported by the reader is reported', () => {
    const reader = path.join('reader', 'ChapterReader.tsx');
    const mutated = (f: string) => (f === reader ? `import { Editor } from '@tiptap/core';\n${read(f)}` : read(f));
    expect(boundaryProblems(mutated)).toEqual([
      `${reader} imports @tiptap/core (Tiptap belongs to editor/content/ only)`,
    ]);
  });

  it('no static import of the editor outside editor/, none of the library module outside content/', () => {
    expect(files.some((f) => f === 'App.tsx')).toBe(true);
    expect(boundaryProblems()).toEqual([]);
    expect(read('App.tsx')).toMatch(/lazy\(\(\) => import\('\.\/editor\/ChapterEditorPage'\)/);
    expect(read(path.join('editor', 'content', 'index.ts'))).toMatch(/await import\('\.\/TiptapEditor'\)/);
  });

  it('mutant: a static import of the editor into the listing is reported', () => {
    const listing = path.join('list', 'ChapterList.tsx');
    const mutated = (f: string) =>
      f === listing ? `import { ChapterEditor } from '../editor/ChapterEditor';\n${read(f)}` : read(f);
    expect(boundaryProblems(mutated)).toEqual([`${listing} imports ../editor/ChapterEditor statically`]);
  });

  it('mutant: the page importing the library module statically is reported', () => {
    const page = path.join('editor', 'ChapterEditor.tsx');
    const mutated = (f: string) =>
      f === page ? `import { TiptapEditor } from './content/TiptapEditor';\n${read(f)}` : read(f);
    expect(boundaryProblems(mutated)).toEqual([
      `${page} imports the editor library module ./content/TiptapEditor statically`,
    ]);
  });

  it('mutant: an eager @mish/ui/menu import in the toolbar is reported; a type import is not', () => {
    const toolbar = path.join('editor', 'content', 'EditorToolbar.tsx');
    expect(read(toolbar)).toMatch(/^import type \{[^}]*\} from '@mish\/ui\/menu';$/m);
    const mutated = (f: string) =>
      f === toolbar ? `import { MenuButton } from '@mish/ui/menu';\n${read(f)}` : read(f);
    expect(boundaryProblems(mutated)).toEqual([
      `${toolbar} imports @mish/ui/menu statically (the toolbar menus load on the first press, M3-14)`,
    ]);
  });

  it('#234 mutant: a static import of the student preview into the editor page is reported', () => {
    const page = path.join('editor', 'ChapterEditor.tsx');
    expect(read(page)).toMatch(/lazyRetry\(\(\) =>\s*import\('\.\/StudentPreview'\)/);
    const mutated = (f: string) =>
      f === page ? `import { StudentPreview } from './StudentPreview';\n${read(f)}` : read(f);
    expect(boundaryProblems(mutated)).toEqual([
      `${page} imports the student preview statically (it loads when the teacher asks for it, #234)`,
    ]);
  });

  it('PV-13 mutants: a static import of the versions page into the editor or of Unavailable into App.tsx is reported', () => {
    const page = path.join('editor', 'ChapterEditor.tsx');
    const reader = path.join('reader', 'ChapterReader.tsx');
    expect(read(path.join('editor', 'versionsEntry.tsx'))).toMatch(/lazyRetry\(\(\) => import\('\.\/VersionsPage'\)/);
    expect(read(path.join('editor', 'ConflictDialog.tsx'))).toMatch(
      /lazyRetry\(\(\) =>\s*import\('\.\/VersionsPage'\)\.then\(\(module\) => \(\{ default: module\.ConflictDiff \}\)\)/,
    );
    expect(read(reader)).toMatch(/import Unavailable from '\.\/Unavailable'/);
    expect(read('App.tsx')).toMatch(/lazy\(\(\) => import\('\.\/reader\/ChapterReader'\)/);
    const mutated = (f: string) =>
      f === page
        ? `import { VersionsPage } from './VersionsPage';\nimport { diffBySubchapter } from './diff';\n${read(f)}`
        : f === 'App.tsx'
          ? `import Unavailable from './reader/Unavailable';\n${read(f)}`
          : read(f);
    expect(boundaryProblems(mutated).sort()).toEqual(
      [
        `${page} imports ./VersionsPage statically (PV-13: lazy only)`,
        `${page} imports ./diff statically (PV-13: lazy only)`,
        `App.tsx imports ./reader/Unavailable statically (PV-13: the reader chunk only)`,
      ].sort(),
    );
  });
});
