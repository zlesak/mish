// #993: a page that only says something is wrong or cannot be shown is the card of @mish/ui (StatePage, ErrorView),
// never a bare notice or empty state under the h1. This catches the plain form: the notice first in the page template.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const BARE = /<(?:Shell)?Page\b[^\n]*>\s*(?:<>\s*)?<(?:Notification|EmptyState)\b/g;

const sources = readdirSync(inRepo('apps'), { withFileTypes: true })
  .filter((app) => app.isDirectory())
  .flatMap((app) => {
    const root = path.join('apps', app.name, 'src');
    return readdirSync(inRepo(root), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => path.join(root, file));
  });

describe('whole-page states', () => {
  it('recognises a bare notice as the content of a page', () => {
    expect('<Page title={t("a")}>\n  <Notification tone="info" />'.match(BARE)).toHaveLength(1);
    expect('<ShellPage title={t("a")}>\n  <>\n  <EmptyState />'.match(BARE)).toHaveLength(1);
    expect('<Page title={a}>\n  <div>\n    <Notification />'.match(BARE)).toBeNull();
  });

  it('no page of an app is only a bare notice', () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.filter((file) => readFileSync(inRepo(file), 'utf8').match(BARE))).toEqual([]);
  });
});
