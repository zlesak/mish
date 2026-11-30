// Tiptap (the editor library) and the editor page load only on the editor routes (M2-10 Done: the library is not in
// the downloads of /chapters and /chapters/:id; the e2e network test is the live check). Statically: nothing outside
// editor/ imports the editor except App.tsx through a dynamic import(), and inside editor/ only content/ may name the
// library (adapter.ts), and only content/index.ts imports content/ — lazily.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '..');
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
);
const read = (f: string) => readFileSync(path.join(src, f), 'utf8');

/** Static imports (`import … from '…'`, `export … from '…'`) of a source. */
const staticImports = (text: string) =>
  [...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!);

export function boundaryProblems(source: (f: string) => string = read): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const inEditor = file.startsWith(`editor${path.sep}`);
    for (const target of staticImports(source(file))) {
      const resolved = target.startsWith('.') ? path.join(path.dirname(file), target) : target;
      if (!inEditor && resolved.startsWith('editor')) problems.push(`${file} imports ${target} statically`);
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
});
