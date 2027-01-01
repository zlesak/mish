// @vitest-environment jsdom
// The chips, the empty states and the last page as the results page hands them to the shared body (#1005).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, page } from './fakeResultsApi';

let total: number;
const { spy } = fakeApi({
  '/api/results': () => json(page([], total)),
  '/api/groups': () => json({ ...page([{ id: 'g1', name: '1. A' }]), size: 100 }),
  '/api/courses': () => json({ ...page([{ id: 'k1', name: 'Anatomie I' }]), size: 100 }),
  '/api/quizzes': () => json(page([])),
  '/api/chapters': () => json(page([])),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:results.${key}`, values);
const search = () => new URL(currentLocation(), 'https://app').searchParams;

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  await warmUp(i18n, '/quizzes/results');
});
afterEach(() => {
  cleanup();
  total = 0;
});

describe('results page: chips and states', () => {
  it('each chip removes its own criterion', async () => {
    render(remote(i18n, '/quizzes/results?student=u1&group=g1&course=k1&from=2026-11-01&to=2026-11-30'));
    const day = (value: string) => new Intl.DateTimeFormat('cs').format(new Date(`${value}T12:00:00Z`));
    for (const [key, label] of [
      ['student', t('filters.chip.student', { name: 'u1' })],
      ['group', t('filters.chip.group', { name: '1. A' })],
      ['course', t('filters.chip.course', { name: 'Anatomie I' })],
      ['from', t('filters.chip.from', { date: day('2026-11-01') })],
      ['to', t('filters.chip.to', { date: day('2026-11-30') })],
    ] as const) {
      const chip = await screen.findByRole('button', { name: t('filters.remove', { label }) });
      act(() => chip.click());
      await vi.waitFor(() => expect(search().has(key)).toBe(false));
    }
  });

  it('nothing matching offers to clear the filters; a page past the end leads to the last one', async () => {
    render(remote(i18n, '/quizzes/results?q=x'));
    await screen.findByRole('heading', { level: 2, name: t('noMatch.title') });
    const clear = screen.getAllByRole('button', { name: t('filters.clearAll') }).at(-1)!;
    act(() => clear.click());
    await vi.waitFor(() => expect(search().has('q')).toBe(false));
    await screen.findByRole('heading', { level: 2, name: t('empty.title') });
    cleanup();
    total = 45;
    render(remote(i18n, '/quizzes/results?q=y&page=9'));
    const last = await screen.findByRole('link', { name: t('pastEnd.link', { page: 3 }) });
    expect(last.getAttribute('href')).toBe('/quizzes/results?q=y&page=3');
  });
});
