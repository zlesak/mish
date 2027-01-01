// @vitest-environment jsdom
// The states and page links of the table of students as it hands them to the shared body (#1005).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, page, problem } from '../results/fakeResultsApi';

const PATH = '/quizzes/q1/results/students';
let total: number;
let refused: boolean;
const { spy } = fakeApi({
  '/api/results/students': () => (refused ? problem(403, 'FORBIDDEN') : json(page([], total))),
  '/api/quizzes': () => json(page([])),
  '/api/groups': () => json(page([])),
  '/api/courses': () => json(page([])),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  await warmUp(i18n, PATH);
});
afterEach(() => {
  cleanup();
  total = 0;
  refused = false;
});

describe('students of a quiz: states (#1000)', () => {
  it('a page past the end leads to the last one; no match offers to clear the filters', async () => {
    total = 45;
    render(remote(i18n, `${PATH}?q=a&page=9`));
    const last = await screen.findByRole('link', { name: t('results.pastEnd.link', { page: 3 }) });
    expect(last.getAttribute('href')).toBe(`${PATH}?q=a&page=3`);
    cleanup();
    total = 5;
    render(remote(i18n, `${PATH}?page=9`));
    // The first page without a filter is the page's own address.
    const first = await screen.findByRole('link', { name: t('results.pastEnd.link', { page: 1 }) });
    expect(first.getAttribute('href')).toBe(PATH);
    cleanup();
    total = 0;
    render(remote(i18n, `${PATH}?q=a`));
    await screen.findByText(t('students.noMatch.title'));
    // The search is a chip as on the other lists; the button of the empty table is the second way to clear it.
    expect(screen.getByRole('button', { name: /Odebrat filtr/ })).toBeTruthy();
    const clear = screen.getAllByRole('button', { name: t('results.filters.clearAll') }).at(-1)!;
    act(() => clear.click());
    await vi.waitFor(() => expect(currentLocation()).toBe(PATH));
    expect(await screen.findByText(t('students.empty.title'))).toBeTruthy();
  });

  it('a group or course without an attempt is no search: nothing to clear', async () => {
    total = 0;
    for (const scope of ['group', 'course']) {
      render(remote(i18n, `${PATH}?${scope}=x1`));
      expect(await screen.findByText(t('students.noScope.title', { scope }))).toBeTruthy();
      expect(screen.queryByRole('button', { name: t('results.filters.clearAll') })).toBeNull();
      cleanup();
    }
  });

  it('a refused read says so with a retry; a search over 200 characters is said to be shortened', async () => {
    refused = true;
    render(remote(i18n, `${PATH}?q=${'a'.repeat(201)}`));
    expect(await screen.findByText(t('students.error'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('common.retry') })).toBeTruthy();
    expect(screen.getByText(i18n.t('common:searchNotice.shortened', { max: 200 }))).toBeTruthy();
  });
});
