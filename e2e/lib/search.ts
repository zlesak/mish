// What features/hledani.feature needs (SRC-007, SRC-008; #462): alice's published chapter (all signed-in may read it)
// with the scenario's word only in the text of its second subchapter (not in its name), and her draft with the same
// word and a word of its own. Made through the API, deleted afterwards. The search projection is written by the outbox
// consumer, so `whenIndexed` waits until the listing's search (listChapters `searchText`, the one the UI uses) finds
// both chapters (as their owner).
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { deleteChapterViaApi } from './api';
import { readSeed } from './seed';

export interface SearchScenario {
  /** The searched word as written in the chapters (with diacritics) and as the user types it. */
  written: string;
  typed: string;
  /** A word only the draft has. */
  draftOnly: string;
  published: { id: string; name: string; version: number };
  draft: { id: string; name: string; version: number };
  /** Heading ids of the published chapter's subchapters; the word is in the second. */
  subchapterIds: readonly [string, string];
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

async function createChapter(api: APIRequestContext, name: string, blocks: unknown[]) {
  const { model } = readSeed();
  if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  return ok<{ id: string; version: number }>(
    await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name, content: { blocks }, mainModelId: model },
    }),
    `create chapter ${name}`,
  );
}

/** The two chapters of a scenario (`api` = alice). */
export async function searchScenario(api: APIRequestContext): Promise<SearchScenario> {
  const run = randomUUID().replaceAll('-', '').slice(0, 10);
  const written = `Mozeček${run}`;
  const typed = `mozecek${run}`;
  const draftOnly = `koncept${run}`;
  const subchapterIds = ['hl1', 'hl2'] as const;
  const publishedName = `Kapitola k hledání (e2e) ${run}`;
  const created = await createChapter(api, publishedName, [
    { id: subchapterIds[0], type: 'header', data: { text: 'Kůra', level: 1 } },
    { id: 'hp1', type: 'paragraph', data: { text: 'Šedá kůra pokrývá hemisféry.' } },
    { id: subchapterIds[1], type: 'header', data: { text: 'Koordinace', level: 1 } },
    { id: 'hp2', type: 'paragraph', data: { text: `Pohyby řídí <b>${written}</b> a udržuje rovnováhu.` } },
  ]);
  const published = await ok<{ chapter: { version: number } }>(
    await api.post(`/api/chapters/${created.id}/publish`, {
      data: { version: created.version, access: { audience: 'all-authenticated' } },
    }),
    'publish the chapter',
  );
  const draftName = `Koncept k hledání (e2e) ${run}`;
  const draft = await createChapter(api, draftName, [
    { id: 'dp1', type: 'paragraph', data: { text: `Rozepsaný text: ${written} a ${draftOnly}.` } },
  ]);
  return {
    written,
    typed,
    draftOnly,
    published: { id: created.id, name: publishedName, version: published.chapter.version },
    draft: { id: draft.id, name: draftName, version: draft.version },
    subchapterIds,
  };
}

/** Waits until the search projection has both chapters (the consumer runs after the write commits, AS-05). */
export async function whenIndexed(api: APIRequestContext, scenario: SearchScenario): Promise<void> {
  await expect
    .poll(
      async () => {
        const page = await ok<{ elements: { id: string }[] }>(
          await api.get('/api/chapters', { params: { searchText: scenario.typed } }),
          'list chapters with searchText',
        );
        return page.elements.map((chapter) => chapter.id).sort();
      },
      { timeout: 30_000 },
    )
    .toEqual([scenario.published.id, scenario.draft.id].sort());
}

/** Deletes both chapters; one already gone is fine. */
export async function disposeSearchScenario(api: APIRequestContext, scenario: SearchScenario | undefined) {
  if (!scenario) return;
  for (const chapter of [scenario.published, scenario.draft]) {
    const response = await api.get(`/api/chapters/${chapter.id}`);
    if (response.status() === 404) continue;
    await deleteChapterViaApi(api, chapter);
  }
}
