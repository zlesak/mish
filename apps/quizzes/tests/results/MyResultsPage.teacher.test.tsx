// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, shellQueryClient, warmUp } from '../render';
import { fakeApi, json, page, problem, result, type Handler } from './fakeResultsApi';

// The teacher's view of the same listing (#56, R49): results of the quizzes alice owns, with the Student column and
// filter. Who may see which result is the API's decision (it returns only what alice may read); the page shows it.
const bart = result({ userName: 'Bart Student' });
const own = result({ id: 'r9', userId: 'alice-sub', userName: null, name: 'Pánev', quizId: 'q2' });
// Another student whose name is gone (erased user, a gap in users): never "vy" (DEVCR-M3-10 NIT-1).
const erased = result({ id: 'r8', userId: 'gone-sub', userName: null, name: 'Lebka', quizId: 'q3' });
let answer: Handler = () => json(page([bart, own, erased]));
const { spy, requests } = fakeApi({
  '/api/results': (url) => answer(url),
  '/api/groups': () => json({ ...page([{ id: 'g1', name: '1. A' }]), size: 100 }),
  '/api/courses': () => json({ ...page([{ id: 'k1', name: 'Anatomie I' }]), size: 100 }),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  await import('../../src/results/FilterFields');
  await warmUp(i18n, '/quizzes/results');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
  answer = () => json(page([bart, own, erased]));
});

describe('results listing for a teacher', () => {
  it('#56: the page is "Výsledky kvízů" with a Student column; the teacher\'s own result says "vy"; each row links to the quiz overview', async () => {
    render(remote(i18n, '/quizzes/results'));
    expect(await screen.findByRole('heading', { level: 1, name: t('results.titleTeacher') })).toBeTruthy();
    const row = (await screen.findByRole('link', { name: 'Kosti stehna' })).closest('li')!;
    expect(within(row).getByText('Bart Student')).toBeTruthy();
    const mine = screen.getByRole('link', { name: 'Pánev' }).closest('li')!;
    expect(within(mine).getByText(t('results.meta.you'))).toBeTruthy();
    expect(
      within(row)
        .getByRole('link', { name: t('results.overviewLink') })
        .getAttribute('href'),
    ).toBe('/quizzes/q1/results');
  });

  it('M3-12: "vy" is decided by the user id, a nameless other student is "neznámý student"; no overview link on own results', async () => {
    render(remote(i18n, '/quizzes/results'));
    const gone = (await screen.findByRole('link', { name: 'Lebka' })).closest('li')!;
    expect(within(gone).getByText(t('results.meta.unknownStudent'))).toBeTruthy();
    expect(within(gone).queryByText(t('results.meta.you'))).toBeNull();
    expect(within(gone).getByRole('link', { name: t('results.overviewLink') })).toBeTruthy();
    // alice's own result of a quiz she may not own: the overview would be a 403 page (DEVCR-M3-10 NIT-4).
    const mine = screen.getByRole('link', { name: 'Pánev' }).closest('li')!;
    expect(within(mine).queryByRole('link', { name: t('results.overviewLink') })).toBeNull();
  });

  it("#56: filter by student is a userId query with the student's name in the chip; sorting by student is offered", async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results?student=bart-sub'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(requests('/api/results')[0]!.searchParams.get('userId')).toBe('bart-sub');
    expect(
      screen.getByRole('button', {
        name: t('results.filters.remove', { label: t('results.filters.chip.student', { name: 'Bart Student' }) }),
      }),
    ).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(t('results.filters.sort.label')), 'userName');
    expect(currentLocation()).toContain('sort=userName');
  });

  it('the Student criterion lives in the "Filtry" panel, which offers the students seen on the page', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await user.click(screen.getByRole('button', { name: new RegExp(t('results.filters.panel')) }));
    // #283: Student is a combobox with search (diacritics and case ignored).
    const student = await screen.findByRole('combobox', { name: t('results.filters.student') }, { timeout: 10_000 });
    await user.type(student, 'bart');
    await user.click(await screen.findByRole('option', { name: 'Bart Student' }));
    expect(currentLocation()).toContain('student=bart-sub');
  });

  describe('PV-5: Skupina and Kurz (R87, ASM-067)', () => {
    it('?group= and ?course= are groupId / courseId of the query, with the names in the chips', async () => {
      render(remote(i18n, '/quizzes/results?group=g1&course=k1'));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      const asked = requests('/api/results')[0]!.searchParams;
      expect([asked.get('groupId'), asked.get('courseId')]).toEqual(['g1', 'k1']);
      for (const label of [
        t('results.filters.chip.group', { name: '1. A' }),
        t('results.filters.chip.course', { name: 'Anatomie I' }),
      ])
        expect(await screen.findByRole('button', { name: t('results.filters.remove', { label }) })).toBeTruthy();
      expect(requests('/api/courses')[0]!.searchParams.get('mine')).toBe('true');
    });

    it('without them the query has neither, and no group or course list is asked for', async () => {
      render(remote(i18n, '/quizzes/results'));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      const asked = requests('/api/results')[0]!.searchParams;
      expect([asked.has('groupId'), asked.has('courseId')]).toEqual([false, false]);
      expect([requests('/api/groups').length, requests('/api/courses').length]).toEqual([0, 0]);
    });

    it('the "Filtry" panel offers the teacher’s groups; choosing one writes ?group= and asks with groupId', async () => {
      const user = userEvent.setup();
      render(remote(i18n, '/quizzes/results'));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      await user.click(screen.getByRole('button', { name: new RegExp(t('results.filters.panel')) }));
      await user.click(
        await screen.findByRole('button', { name: new RegExp(t('results.filters.group')) }, { timeout: 10_000 }),
      );
      // Why a colleague's group is not among them (R87).
      expect(screen.getByText(t('results.filters.ownGroups'))).toBeTruthy();
      await user.click(await screen.findByRole('option', { name: '1. A' }));
      expect(currentLocation()).toContain('group=g1');
      await vi.waitFor(() =>
        expect(requests('/api/results').some((u) => u.searchParams.get('groupId') === 'g1')).toBe(true),
      );
    });

    it('a group with no results: its own empty state; another teacher’s group (404): "cannot be used", cleared in one press', async () => {
      const user = userEvent.setup();
      answer = () => json(page([]));
      render(remote(i18n, '/quizzes/results?group=g1'));
      expect(await screen.findByText(t('results.noScopeMatch.title'))).toBeTruthy();
      cleanup();
      answer = (url) => (url.searchParams.has('groupId') ? problem(404, 'NOT_FOUND') : json(page([bart])));
      render(remote(i18n, '/quizzes/results?group=cizi'));
      expect(await screen.findByText(t('results.scopeGone.title'))).toBeTruthy();
      // #425: the count says nothing next to it, not "Počítám výsledky…".
      expect(screen.queryByText(t('results.counting'))).toBeNull();
      await user.click(screen.getByRole('button', { name: t('results.scopeGone.clear') }));
      expect(await screen.findByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
      expect(currentLocation()).not.toContain('group=');
    });

    it('#425: the group is gone while its rows are shown: a refetch says "cannot be used", the count no stale number', async () => {
      const client = shellQueryClient();
      render(remote(i18n, '/quizzes/results?group=g1', client));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      const region = screen.getAllByRole('status').find((s) => s.closest('form'))!;
      expect(region.textContent).toBe(t('results.count', { count: 3 }));
      answer = () => problem(404, 'NOT_FOUND');
      // Wait past the query's batched notification, so the page has rendered the failed refetch.
      await act(async () => {
        await client.refetchQueries({ type: 'active' });
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(await screen.findByText(t('results.scopeGone.title'))).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Kosti stehna' })).toBeNull();
      expect(region.textContent).toBe('');
    });

    it('#410: another teacher’s course (403) says "cannot be used" after one request, under the shell’s default retries', async () => {
      answer = (url) => (url.searchParams.has('courseId') ? problem(403, 'FORBIDDEN') : json(page([bart])));
      render(remote(i18n, '/quizzes/results?course=cizi', shellQueryClient()));
      expect(await screen.findByText(t('results.scopeGone.title'))).toBeTruthy();
      expect(requests('/api/results')).toHaveLength(1);
    });
  });
});
