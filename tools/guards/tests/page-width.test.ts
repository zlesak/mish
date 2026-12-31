// NAV-021 (#992): a page takes its width from one place, the Page template of @mish/ui (`.main`, or `data-page-column`
// in a screen with a scene). A centred column or a wide cap of its own in a stylesheet would make one page narrower or
// wider than the navigation. jsdom has no layout, so this is checked in the stylesheets; e2e/specs/page-width.spec.ts
// compares the edges in a browser. tools/guards/turbo.json lists the stylesheets as inputs of the test task.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SOURCES = ['apps/*/src/**/*.css', 'packages/ui/src/**/*.css'];

/** Stylesheets that centre or cap something on purpose, `file` → what and why. */
const OWN_WIDTH: Record<string, string> = {
  'packages/ui/src/patterns/Page/Page.module.css': 'the one place that gives a page its width',
  'packages/ui/src/patterns/AppHeader/AppHeader.module.css': 'the navigation, whose edges the pages keep',
  'packages/ui/src/patterns/AppFooter/AppFooter.module.css': 'the footer, the same column',
  'apps/shell/src/landing/Interactive.module.css': 'the landing page, a layout of its own',
  'apps/shell/src/landing/Lower.module.css': 'the landing page, a layout of its own',
  'apps/shell/src/auth/SignOutDialog.module.css': 'a dialog',
  'apps/chapters/src/reader/Reader.module.css': 'below a computer: the reader without a scene',
  'apps/models/src/detail/DetailColumns.module.css': 'below a computer: the detail without a scene',
  'apps/models/src/form/ModelForm.module.css': 'the scene of a picture inside the form, not the page',
  'apps/quizzes/src/player/AttemptColumns.module.css': 'the attempt and the result: its own rule (ASM)',
  'apps/shell/src/docs/Docs.module.css': 'below a computer: the column of the documentation',
  'packages/ui/src/patterns/LazySection/LazySection.module.css': 'the message inside a section, not the page',
  'packages/ui/src/patterns/Toggletip/Toggletip.module.css': 'a bubble',
  'packages/ui/src/patterns/Tour/Tour.module.css': 'the card of the guided tour',
};

/** A centred column, the page's maximum, or a cap in rem as wide as a column of a page. */
export function ownWidth(css: string): string[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = rules.match(
    /margin-inline:\s*auto|margin:\s*0\s+auto|--mish-size-content-max|max-(?:inline-size|width):\s*(?:[4-9]\d|\d{3,})(?:\.\d+)?rem/g,
  );
  return found ?? [];
}

const files = () =>
  SOURCES.flatMap((pattern) => globSync(pattern, { cwd: inRepo('.') })).map((f) => f.replaceAll('\\', '/'));
const withOwnWidth = () =>
  files().filter(
    (file) => !file.endsWith('.stories.module.css') && ownWidth(readFileSync(inRepo(file), 'utf8')).length,
  );

describe('NAV-021: one width of all pages', () => {
  it('#992: no stylesheet of an app or of @mish/ui sets a width of a page of its own', () => {
    expect(withOwnWidth().filter((file) => !(file in OWN_WIDTH))).toEqual([]);
  });

  it('#992: every exception is still needed', () => {
    const found = withOwnWidth();
    expect(Object.keys(OWN_WIDTH).filter((file) => !found.includes(file))).toEqual([]);
  });

  it('#992 mutant: a centred column, the maximum and a wide cap are found; a narrow one is not', () => {
    expect(ownWidth('.a { max-inline-size: 47rem; }')).toHaveLength(1);
    expect(ownWidth('.a { margin-inline: auto; max-inline-size: var(--mish-size-content-max); }')).toHaveLength(2);
    expect(ownWidth('/* margin: 0 auto */ .a { max-inline-size: 24rem; }')).toEqual([]);
  });
});
