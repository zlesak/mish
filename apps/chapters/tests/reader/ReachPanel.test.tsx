// @vitest-environment jsdom
// "Dosah kapitoly" (AN-5, AN-026/AN-027): the table the API's figures make, the "Zatím málo dat" state below 5 students
// (`learnerCount: null`, R91), a hidden figure (null) that says why instead of showing 0, and the table that carries
// every number the bars show.
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import ReachPanel from '../../src/reader/ReachPanel';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let answer: () => Response;
const spy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  return url.pathname === '/api/analytics/chapters/c1/reach' ? answer() : json({ code: 'NOT_FOUND', status: 404 }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', spy);
});
afterEach(() => {
  cleanup();
  spy.mockClear();
});
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`analytics:${key}`, values);

const panel = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <MemoryRouter>
          <ReachPanel chapterId="c1" />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

const sufficient = {
  chapterId: 'c1',
  learnerCount: 12,
  sufficient: true,
  readingTimeMeasured: true,
  subchapters: [
    { subchapterId: 's1', title: 'Úvod', opened: 7, completed: 6, medianDwellMs: 95_000 },
    { subchapterId: 's2', title: 'Kostra', opened: null, completed: null, medianDwellMs: 42_000 },
  ],
};

describe('ReachPanel', () => {
  it('shows each subchapter with the figures the API sent, the share of the students and the median reading time', async () => {
    answer = () => json(sufficient);
    panel();
    expect(await screen.findByRole('heading', { level: 2, name: t('reach.title') })).toBeTruthy();
    expect(await screen.findByText(t('reach.learners', { count: 12 }))).toBeTruthy();
    const table = screen.getByRole('table', { name: t('reach.caption') });
    const first = within(table).getByRole('rowheader', { name: 'Úvod' }).closest('tr')!;
    expect(within(first).getByText(t('reach.share', { count: 7, total: 12 }))).toBeTruthy();
    expect(within(first).getByText(t('reach.share', { count: 6, total: 12 }))).toBeTruthy();
    expect(within(first).getByText(t('reach.durationMinutes', { minutes: 1, seconds: 35 }))).toBeTruthy();
    // the group trend, not an assessment of a student
    expect(screen.getByText(t('reach.intro'))).toBeTruthy();
  });

  it('a hidden figure (null) is a dash with its reason for a screen reader, never a 0', async () => {
    answer = () => json(sufficient);
    panel();
    const table = await screen.findByRole('table', { name: t('reach.caption') });
    const second = within(table).getByRole('rowheader', { name: 'Kostra' }).closest('tr')!;
    expect(within(second).getAllByText(t('reach.hiddenText'))).toHaveLength(2);
    expect(within(second).queryByText(/^0$/)).toBeNull();
    expect(within(second).getByText(t('reach.durationSeconds', { seconds: 42 }))).toBeTruthy();
    // no bar without a number
    expect(second.querySelector('meter')).toBeNull();
  });

  it('AN-047: reading time that is not measured is said so, with no column and no zero', async () => {
    answer = () =>
      json({
        ...sufficient,
        readingTimeMeasured: false,
        subchapters: sufficient.subchapters.map((s) => ({ ...s, medianDwellMs: null })),
      });
    panel();
    const table = await screen.findByRole('table', { name: t('reach.captionWithoutTime') });
    expect(within(table).queryByRole('columnheader', { name: t('reach.median') })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: t('reach.opened') })).toBeNull();
    expect(within(table).getByRole('columnheader', { name: t('reach.completed') })).toBeTruthy();
    // Each row: the name, how many finished and the bar.
    for (const row of within(table).getAllByRole('row').slice(1)) expect(row.children).toHaveLength(3);
    expect(screen.getByText(t('reach.introWithoutTime'))).toBeTruthy();
    expect(screen.getByText(t('reach.timeNotMeasured'))).toBeTruthy();
  });

  it('every bar has its number in the table: the chart adds nothing the table does not say', async () => {
    answer = () => json(sufficient);
    panel();
    const table = await screen.findByRole('table', { name: t('reach.caption') });
    const meters = table.querySelectorAll('meter');
    expect(meters).toHaveLength(1);
    expect(meters[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(meters[0]!.getAttribute('value')).toBe('6');
    expect(meters[0]!.getAttribute('max')).toBe('12');
  });

  it('#320: the table scrolls in a region named by its caption that Tab reaches (a keyboard user can scroll it at 320 px)', async () => {
    answer = () => json(sufficient);
    panel();
    const table = await screen.findByRole('table', { name: t('reach.caption') });
    const region = screen.getByRole('region', { name: t('reach.caption') });
    expect(region.contains(table)).toBe(true);
    await userEvent.tab();
    expect(document.activeElement).toBe(region);
  });

  it('below 5 students (R91: `learnerCount: null`, also for nobody) only "Zatím málo dat", no number and no table', async () => {
    answer = () =>
      json({ chapterId: 'c1', learnerCount: null, sufficient: false, subchapters: [], readingTimeMeasured: true });
    const { container } = panel();
    expect(await screen.findByText(t('reach.insufficient.title'))).toBeTruthy();
    // the server sends no count below 5 (0 included); the page must not make one up, not even "nobody opened it"
    for (const count of [0, 1, 4]) expect(screen.queryByText(t('reach.learners', { count }))).toBeNull();
    expect(container.textContent).toBe(
      [t('reach.title'), t('reach.intro'), t('reach.insufficient.title'), t('reach.insufficient.text')].join(''),
    );
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a refusal (403) shows the load error without table or numbers', async () => {
    answer = () => json({ type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    panel();
    expect(await screen.findByText(t('reach.error'))).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
