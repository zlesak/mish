// @vitest-environment jsdom
// The chips, the empty states and the last page as this listing hands them to the shared body (#1005).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

let i18n: I18n;
let total: number;
const fetchSpy = vi.fn(
  async (_input: RequestInfo | URL) =>
    new Response(JSON.stringify({ total, page: 0, elements: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
);
const t = (key: string, options?: Record<string, unknown>) => i18n.t(`chapters:list.${key}`, options ?? {});
const remove = (label: string) => screen.findByRole('button', { name: t('filters.remove', { label }) });
const search = () => new URL(currentLocation(), 'https://app').searchParams;

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  total = 0;
});

describe('chapters listing: chips and states', () => {
  it('each chip removes its own criterion; the removed scope is remembered (#57)', async () => {
    localStorage.setItem('mish.chapters.scope', 'mine');
    render(remote(i18n, '/chapters?state=draft&owner=u1&owner=u2&from=2026-11-01&to=2026-11-30'));
    await vi.waitFor(() => expect(search().get('scope')).toBe('mine'));
    const press = async (label: string) => {
      const chip = await remove(label);
      act(() => chip.click());
    };
    await press(t('filters.chip.draft'));
    await vi.waitFor(() => expect(search().has('state')).toBe(false));
    // No item here names either owner: both chips read alike, the first is u1.
    const unnamed = screen.getAllByRole('button', {
      name: t('filters.remove', { label: t('filters.chip.ownerUnnamed') }),
    });
    expect(unnamed).toHaveLength(2);
    act(() => unnamed[0]!.click());
    await vi.waitFor(() => expect(search().getAll('owner')).toEqual(['u2']));
    const day = (value: string) => new Intl.DateTimeFormat('cs').format(new Date(`${value}T12:00:00Z`));
    await press(t('filters.chip.from', { date: day('2026-11-01') }));
    await vi.waitFor(() => expect(search().has('from')).toBe(false));
    await press(t('filters.chip.to', { date: day('2026-11-30') }));
    await vi.waitFor(() => expect(search().has('to')).toBe(false));
    // A chosen owner goes before "Moje" (CH-071): its chip is back once the last owner is removed.
    expect(screen.queryByRole('button', { name: t('filters.remove', { label: t('filters.scope.mine') }) })).toBeNull();
    await press(t('filters.chip.ownerUnnamed'));
    await vi.waitFor(() => expect(search().has('owner')).toBe(false));
    await press(t('filters.scope.mine'));
    await vi.waitFor(() => expect(search().has('scope')).toBe(false));
    expect(localStorage.getItem('mish.chapters.scope')).toBe('all');
  });

  it('nothing matching offers to clear the filters; a page past the end leads to the last one', async () => {
    render(remote(i18n, '/chapters?q=x'));
    await screen.findByRole('heading', { level: 2, name: t('noMatch.title') });
    const clear = screen.getAllByRole('button', { name: t('filters.clearAll') }).at(-1)!;
    act(() => clear.click());
    await vi.waitFor(() => expect(search().has('q')).toBe(false));
    await screen.findByRole('heading', { level: 2, name: t('empty.title') });
    cleanup();
    total = 45;
    render(remote(i18n, '/chapters?q=y&page=9'));
    const last = await screen.findByRole('link', { name: t('pastEnd.link', { page: 3 }) });
    expect(last.getAttribute('href')).toBe('/chapters?q=y&page=3');
  });
});
