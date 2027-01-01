// The search over the guides as they ship (#1060, DOC-009): what a new teacher or student would type finds the guide.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { visibleEntries, type DocsEntry, type DocsGuide } from '../../src/docs/guide';
import { guideSections, queryWords, searchGuides } from '../../src/docs/search';

const stores = { public: 'public/docs', role: '../api/guides' };
const read = <T>(store: string, file: string) =>
  JSON.parse(readFileSync(path.resolve(__dirname, '../..', store, file), 'utf8')) as T;
const storeOf = (entry: DocsEntry) => (entry.roles.length ? stores.role : stores.public);
const all = Object.values(stores).flatMap((store) => read<DocsEntry[]>(store, 'index.json'));

function search(role: string, query: string) {
  const entries = visibleEntries(all, [role]);
  const texts = new Map(
    entries.map((e) => [e.id, guideSections(read<DocsGuide>(storeOf(e), `${e.id}.json`).blocks)]),
  );
  return searchGuides(entries, texts, queryWords(query)).map((hit) => hit.entry.id);
}

describe('search of the shipped guides', () => {
  it.each([
    ['teacher', 'spolupráce na kapitole', 'chapter-edit'],
    ['teacher', 'co vidí učitel o studentovi', 'dashboard'],
    ['teacher', 'vyučujícímu', 'profile-roles'],
    ['teacher', 'kód skupiny', 'groups'],
    ['student', 'kód skupiny', 'group-join'],
    ['student', 'zapomenuté heslo', 'profile-roles'],
    ['teacher', 'nahrát 3D model', 'model-create'],
    ['teacher', 'zpřístupnit kapitolu studentům', 'chapter-access'],
    ['teacher', 'výsledky studentů', 'quiz-results'],
    ['teacher', 'jak vytvořit nový kvíz', 'quiz-create'],
    ['student', 'jak se zapsat do skupiny', 'group-join'],
    ['student', 'časový limit kvízu', 'quiz-view'],
    ['student', 'co se o mně zaznamenává', 'my-study'],
  ])('%s: „%s“ has %s among the first three', (role, query, guide) => {
    expect(search(role, query).slice(0, 3)).toContain(guide);
  });
});
