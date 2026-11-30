// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

// "Vytvořit kapitolu" (M2-10, hand-off of M2-8; board KStavy "Prázdný výpis"): the teacher's way into the editor, in
// the empty listing and next to the h1 (a student gets neither: ChapterList.student.test.tsx).
let i18n: I18n;
const empty = { total: 0, page: 0, elements: [] };
beforeAll(async () => {
  i18n = await loadI18n();
  await import('./ChapterList');
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () => new Response(JSON.stringify(empty), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
  );
});
afterEach(() => cleanup());

const create = () => i18n.t('chapters:list.create');

describe('creating from the listing', () => {
  it('a teacher: the empty state and the page offer Vytvořit kapitolu → /chapters/novy', async () => {
    await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
    render(remote(i18n, '/chapters'));
    const emptyState = (await screen.findByRole('heading', { level: 2, name: i18n.t('chapters:list.empty.title') }))
      .parentElement!;
    expect(within(emptyState).getByRole('link', { name: create() }).getAttribute('href')).toBe('/chapters/novy');
    expect(screen.getAllByRole('link', { name: create() })).toHaveLength(2);
  });
});
