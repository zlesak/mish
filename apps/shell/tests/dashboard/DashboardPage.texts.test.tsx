// @vitest-environment jsdom
// #818: the overview asks for the texts it shows, "Moje studium" and the tour's offer included, and never shows a key.
// One test after another in one file: a catalogue that failed is imported again, one that came stays.
import type { ComponentType } from 'react';
import { Suspense } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { fakeApi, json, page, studySummary } from './fake-api';

const gate = vi.hoisted(() => ({ offline: true, open: () => {}, wait: Promise.resolve() as Promise<void> }));
const first = vi.hoisted(() => {
  const asked: string[] = [];
  let open = () => {};
  const overview = new Promise<void>((done) => (open = done));
  return { asked, open: () => open(), overview };
});
const held = async (name: string, original: () => Promise<unknown>) => {
  first.asked.push(name);
  await gate.wait;
  if (gate.offline) throw new Error('Loading chunk failed.');
  return original();
};
vi.mock('../../../../packages/i18n/locales/cs/study.json', (original) => held('study', original));
vi.mock('../../../../packages/i18n/locales/cs/tour.json', (original) => held('tour', original));
vi.mock('../../../../packages/i18n/locales/cs/dashboard.json', async (original) => {
  await first.overview;
  return original();
});

let Dashboard: ComponentType;
/** The instance of the visit that failed: the next visit is one of the same page load. */
let visited: I18n;
const empty = () => json(page([]));
const api = fakeApi({
  '/api/chapters/reading-progress': empty,
  '/api/attempts/mine': () => json([]),
  '/api/quizzes': empty,
  '/api/results': empty,
  '/api/chapters': empty,
  '/api/analytics/me/summary': () => json(studySummary()),
  '/api/courses': empty,
});

beforeAll(async () => {
  // The notice about the data on learning (AN-070) comes before the offer of the tour: put away here.
  localStorage.setItem('mish.data-notice.bart-sub', '1');
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  vi.stubGlobal('fetch', api.spy);
  ({ default: Dashboard } = await import('../../src/dashboard/DashboardPage'));
  await act(() => setup.client.restore());
}, 60_000);
afterEach(cleanup);

const open = (i18n: I18n) =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Suspense fallback={<p>waiting</p>}>
            <Dashboard />
          </Suspense>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

it('asks for all at once; without two of them: no key, no offer, and "Moje studium" says it did not load', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const i18n = (visited = await createI18n({ language: 'cs', namespaces: ['shell'] }));
  open(i18n);
  // All three at once: the other two are asked for while the overview's own are still on their way.
  await vi.waitFor(() => expect([...first.asked].sort()).toEqual(['study', 'tour']));
  first.open();
  await screen.findByRole('heading', { level: 1 });
  const study = screen.getByRole('region', { name: i18n.t('dashboard:study.title') });
  expect(within(study).getByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('region', { name: /offer|prohlédnout/i })).toBeNull();
  expect(document.body.textContent).not.toMatch(/(compact|offer|tips)\./);
});

it('asks again on the next visit, and only "Moje studium" waits for the answer', async () => {
  gate.offline = false;
  gate.wait = new Promise((done) => (gate.open = done));
  const i18n = visited;
  await act(async () => void open(i18n));
  // The rest of the overview is there while the block waits.
  expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  expect(screen.getByRole('region', { name: i18n.t('dashboard:news.title') })).toBeTruthy();
  const study = screen.getByRole('region', { name: i18n.t('dashboard:study.title') });
  expect(within(study).queryByRole('alert')).toBeNull();
  expect(study.textContent).toContain(i18n.t('dashboard:loading', { title: i18n.t('dashboard:study.title') }));
  await act(async () => gate.open());
  // The text is read on every try: its catalogue comes with the answer.
  await vi.waitFor(() => expect(screen.getByText(i18n.t('study:compact.empty'))).toBeTruthy(), { timeout: 5000 });
});

it('comes with both at once: nothing of the page before them', async () => {
  gate.offline = false;
  gate.wait = new Promise((done) => (gate.open = done));
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell', 'dashboard'] });
  open(i18n);
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.queryByRole('heading')).toBeNull();
  gate.open();
  await screen.findByRole('heading', { level: 1 });
  expect(screen.getByRole('region', { name: i18n.t('tour:offer.title') })).toBeTruthy();
  expect(screen.getByRole('region', { name: i18n.t('dashboard:study.title') })).toBeTruthy();
  expect(i18n.hasResourceBundle('cs', 'study')).toBe(true);
});
