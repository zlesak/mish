// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { LEARNING_PREFERENCES_EVENT } from '@mish/learning/signal';
import { json, problem, studySummary } from '../dashboard/fake-api';
import { freshAuth, tokensFor } from '../auth';

// "Data o mém učení" in the profile (AN-8, ADR 0008 R74; AN-050, AN-051): the student sees what is recorded, how much
// and for how long, and can object. The page holds no privacy logic (the server stores and enforces the objection), so
// these tests feed it the contract's shapes, toggle the objection and check what is sent, what is shown and that the
// collectors of the page are told (the window event of @mish/learning/signal) only after the server saved the change.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let i18n: I18n;
const DATA = '/api/analytics/me/data';
const PREFS = '/api/analytics/me/preferences';

const learningData = (over: Record<string, unknown> = {}) => ({
  collection: { collect: true, client: true, readingTime: true },
  objection: { objection: false, since: null },
  retentionDays: 395,
  oldestRecord: '2026-11-02T09:00:00Z',
  categories: [
    { category: 'chapterOpened', tier: 'T1', count: 3 },
    { category: 'subchapter-completed', tier: 'T1', count: 0 },
    { category: 'quiz-attempted', tier: 'T1', count: 2 },
    { category: 'quiz-completed', tier: 'T1', count: 1 },
    { category: 'subchapterDwell', tier: 'T2', count: 1250 },
    { category: 'model-view', tier: 'T2', count: 0 },
    { category: 'area-select', tier: 'T2', count: 0 },
  ],
  ...over,
});

let data: () => Response | Promise<Response>;
let save: (body: { objection: boolean }) => Response | Promise<Response>;
const calls: { method: string; path: string; body: unknown; search: string }[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
  calls.push({ method, path: url.pathname, body, search: url.search });
  if (url.pathname === DATA) return data();
  if (url.pathname === PREFS && method === 'PUT') return save(body as { objection: boolean });
  if (url.pathname === '/api/analytics/me/summary') return json(studySummary());
  return problem(404, 'NOT_FOUND');
});
const announced: boolean[] = [];
const onAnnounce = (event: Event) => announced.push((event as CustomEvent<{ objection: boolean }>).detail.objection);

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
beforeEach(() => {
  data = () => json(learningData());
  save = ({ objection }) => json({ objection, since: objection ? '2026-12-11T08:30:00Z' : null });
  calls.length = 0;
  announced.length = 0;
  window.addEventListener(LEARNING_PREFERENCES_EVENT, onAnnounce);
  vi.resetModules();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  window.removeEventListener(LEARNING_PREFERENCES_EVENT, onAnnounce);
  fetchSpy.mockClear();
  vi.unstubAllGlobals();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`profile:data.${key}`, values);

async function renderProfile(roles: string[] = ['student']) {
  const setup = await freshAuth(tokensFor('bart-sub', roles, 'Bart'));
  vi.stubGlobal('fetch', fetchSpy);
  const { ProfilePage } = await import('../../src/profile/ProfilePage');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/profile']}>
          <ProfilePage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
}
const section = () => screen.findByRole('region', { name: t('title') });
const checkbox = async () => within(await section()).findByRole('checkbox', { name: t('objection.label') });
/** The message as the box says it: the first sentence as its title, the rest as its text. */
const message = (key: string) => t(key).replace(/(?<=\.) /, '');
const saying = async (key: string) =>
  vi.waitFor(async () =>
    expect((await screen.findByText(t(key).split(/(?<=\.) /)[0]!)).closest('[aria-live]')?.textContent).toBe(
      message(key),
    ),
  );
const requests = (p: string, method = 'GET') => calls.filter((c) => c.path === p && c.method === method);

describe('Data o mém učení in the profile (AN-8)', () => {
  it('CH-076: the profile says where a model is counted and that the one in a chapter is not', async () => {
    await renderProfile();
    const panel = await section();
    const table = await within(panel).findByRole('table', { name: t('records.caption') });
    const kinds = within(table)
      .getAllByRole('rowheader')
      .map((cell) => cell.textContent);
    expect(kinds[5]).toBe(
      'Prohlížení modelu na jeho stránce (doba, počet otočení, přiblížení a přepnutí textury); model v kapitole se nepočítá',
    );
    expect(kinds[6]).toBe('Kliknutí na texturu modelu (na stránce modelu a v kvízu; v kapitole se nepočítá)');
    expect(within(panel).getByText(t('collection', { state: 'all' })).textContent).toContain(
      'prohlížení modelů na jejich stránkách',
    );
  });

  it('AN-051: a student sees why, a link to Informace, the collection state and a table of record kinds with counts', async () => {
    await renderProfile();
    const panel = await section();
    expect(within(panel).getByRole('heading', { level: 2, name: t('title') })).toBeTruthy();
    expect(within(panel).getByText(t('lead'))).toBeTruthy();
    expect(
      within(panel)
        .getByRole('link', { name: t('infoLink') })
        .getAttribute('href'),
    ).toBe('/info#learning-analytics');
    expect(await within(panel).findByText(t('collection', { state: 'all' }))).toBeTruthy();
    const table = within(panel).getByRole('table', { name: t('records.caption') });
    // the table scrolls at 320 px in a region named by its caption that the keyboard reaches (#320)
    const box = within(panel).getByRole('region', { name: t('records.caption') });
    expect(box.tabIndex).toBe(0);
    expect(box.contains(table)).toBe(true);
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      // without the label a narrow window shows beside a value, which a screen reader does not hear
      .map((row) =>
        [...row.querySelectorAll('th, td')].map((c) => c.lastChild?.textContent?.replaceAll('\u00a0', ' ')),
      );
    expect(rows[0]).toEqual([t('category', { category: 'chapterOpened' }), t('tier', { tier: 'T1' }), '3']);
    expect(rows[4]).toEqual([t('category', { category: 'subchapterDwell' }), t('tier', { tier: 'T2' }), '1 250']);
    expect(rows).toHaveLength(7);
    // #666: where the columns have no room each row is its name with pairs under it
    expect(table.className).toMatch(/pairs/);
    const labels = [...table.querySelectorAll('tbody tr:first-child td > [aria-hidden]')];
    expect(labels.map((l) => l.textContent)).toEqual([t('records.source'), t('records.count')]);
    // the catalog's select really resolves (a broken ICU message would render the same garbage on both sides)
    expect(rows[0]![0]).toBe('Otevření kapitoly');
    expect(rows[4]![1]).toBe('prohlížeč');
    expect(within(panel).getByText(new RegExp(t('records.oldest', { date: '2. 11. 2026' })))).toBeTruthy();
    expect(within(panel).getByText(new RegExp(t('records.retention', { days: 395 })))).toBeTruthy();
    // the one read carries no user id
    expect(requests(DATA).map((r) => r.search)).toEqual(['']);
  });

  it('AN-051: without records it says so; with collection off or browser collection off it says that, calmly', async () => {
    data = () =>
      json(
        learningData({
          oldestRecord: null,
          collection: { collect: false, client: false, readingTime: true },
          categories: [],
        }),
      );
    await renderProfile();
    const panel = await section();
    expect(await within(panel).findByText(t('collection', { state: 'off' }))).toBeTruthy();
    expect(within(panel).getByText(new RegExp(t('records.none')))).toBeTruthy();
    cleanup();
    data = () => json(learningData({ collection: { collect: true, client: false, readingTime: true } }));
    await renderProfile();
    expect(await within(await section()).findByText(t('collection', { state: 'server' }))).toBeTruthy();
  });

  it('AN-047: reading time that is not measured says so instead of 0', async () => {
    data = () =>
      json(
        learningData({
          collection: { collect: true, client: true, readingTime: false },
          categories: [{ category: 'subchapter-dwell', tier: 'T2', count: 0 }],
        }),
      );
    await renderProfile();
    const panel = await section();
    const table = await within(panel).findByRole('table');
    const cells = [...table.querySelectorAll('tbody td')].map((c) => c.lastChild?.textContent);
    expect(cells.at(-1)).toBe(t('records.notMeasured'));
    expect(within(panel).getByText(t('collection', { state: 'noReadingTime' }))).toBeTruthy();
  });

  it('AN-050: the objection is a labelled checkbox with its effect explained; checking it saves, shows the date and tells the collectors', async () => {
    await renderProfile();
    const box = await checkbox();
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(box.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent).toBe(t('objection.effect'));
    expect(announced).toEqual([]);
    fireEvent.click(box);
    await vi.waitFor(() => expect(announced).toEqual([true]));
    expect(requests(PREFS, 'PUT').map((r) => r.body)).toEqual([{ objection: true }]);
    expect(((await checkbox()) as HTMLInputElement).checked).toBe(true);
    const panel = await section();
    expect(within(panel).getByText(t('objection.since', { date: '11. 12. 2026' }))).toBeTruthy();
    expect(within(panel).getByRole('status').textContent).toBe(message('objection.saved'));
    // the collection line no longer says the browser sends (DEVCR-AN-8 #2)
    expect(within(panel).getByText(t('collection', { state: 'objection' }))).toBeTruthy();
    expect(within(panel).queryByText(t('collection', { state: 'all' }))).toBeNull();
  });

  it('AN-050: a standing objection shows checked with its date; unchecking takes it back and tells the collectors', async () => {
    data = () => json(learningData({ objection: { objection: true, since: '2026-12-01T10:00:00Z' } }));
    await renderProfile();
    const box = await checkbox();
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(within(await section()).getByText(t('objection.since', { date: '1. 12. 2026' }))).toBeTruthy();
    expect(within(await section()).getByText(t('collection', { state: 'objection' }))).toBeTruthy();
    fireEvent.click(box);
    await vi.waitFor(() => expect(announced).toEqual([false]));
    expect(requests(PREFS, 'PUT').map((r) => r.body)).toEqual([{ objection: false }]);
    await vi.waitFor(async () => expect(((await checkbox()) as HTMLInputElement).checked).toBe(false));
    expect(within(await section()).queryByText(/Námitka platí od/)).toBeNull();
    expect(within(await section()).getByRole('status').textContent).toBe(message('objection.withdrawn'));
  });

  it('#666: a message of more sentences has the first as its title and the rest as its text', async () => {
    await renderProfile();
    fireEvent.click(await checkbox());
    const [first, ...rest] = t('objection.saved').split(/(?<=\.) /);
    const title = await within(await section()).findByText(first!);
    expect(title.textContent).toBe(first);
    expect(within(await section()).getByText(rest.join(' '))).not.toBe(title);
  });

  it('#666: the confirmation stands before the long description, and a failure does not look like a success', async () => {
    await renderProfile();
    const box = await checkbox();
    const status = within(await section()).getByRole('status');
    const description = document.getElementById(box.getAttribute('aria-describedby')!)!;
    expect(status.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(box);
    await vi.waitFor(() => expect(status.textContent).toBe(message('objection.saved')));
    expect(status.querySelector('svg')).not.toBeNull();
    const saved = status.className;
    save = () => problem(400);
    fireEvent.click(box);
    await vi.waitFor(() => expect(status.textContent).toBe(message('objection.failed')));
    expect(status.className).not.toBe(saved);
  });

  it('AN-050: when saving fails the checkbox stays as the server has it, the failure is said, and the collectors are not told', async () => {
    save = () => problem(400);
    await renderProfile();
    fireEvent.click(await checkbox());
    await vi.waitFor(async () =>
      expect(within(await section()).getByRole('status').textContent).toBe(message('objection.failed')),
    );
    expect(((await checkbox()) as HTMLInputElement).checked).toBe(false);
    expect(announced).toEqual([]);
  });

  it('AN-050: while saving the box keeps the focus, says so, and a second click sends nothing more', async () => {
    let finish: (r: Response) => void = () => undefined;
    save = () => new Promise<Response>((resolve) => (finish = resolve));
    await renderProfile();
    const box = await checkbox();
    box.focus();
    fireEvent.click(box);
    await vi.waitFor(async () =>
      expect(within(await section()).getByRole('status').textContent).toBe(message('objection.saving')),
    );
    fireEvent.click(box);
    expect((box as HTMLInputElement).disabled).toBe(false);
    expect(document.activeElement).toBe(box);
    finish(json({ objection: true, since: '2026-12-11T08:30:00Z' }));
    await vi.waitFor(() => expect(announced).toEqual([true]));
    expect(requests(PREFS, 'PUT')).toHaveLength(1);
  });

  it('a failed read shows an error with a retry; the rest of the profile works', async () => {
    data = () => problem(500);
    await renderProfile();
    const panel = await section();
    expect(await within(panel).findByText(t('error.title'))).toBeTruthy();
    data = () => json(learningData());
    fireEvent.click(within(panel).getByRole('button', { name: t('error.retry') }));
    expect(await within(panel).findByRole('checkbox', { name: t('objection.label') })).toBeTruthy();
  });

  it('AN-012: a teacher or an admin has no section and no request (their own use is never recorded)', async () => {
    for (const roles of [
      ['student', 'teacher'],
      ['student', 'admin'],
    ]) {
      await renderProfile(roles);
      await screen.findByRole('heading', { level: 1 });
      expect(screen.queryByRole('region', { name: t('title') })).toBeNull();
      cleanup();
    }
    expect(requests(DATA)).toEqual([]);
  });
});

describe('#441 a successful "Zkusit znovu" keeps the keyboard in the section', () => {
  it('a retry pressed from the keyboard moves the focus to the heading of the section, not to the page', async () => {
    data = () => problem(500);
    await renderProfile();
    const panel = await section();
    expect(await within(panel).findByText(t('error.title'))).toBeTruthy();
    data = () => json(learningData());
    const retry = within(panel).getByRole('button', { name: t('error.retry') });
    // Enter on a focused button: the browser's click with the focus on it.
    retry.focus();
    fireEvent.click(retry);
    expect(await within(panel).findByRole('checkbox', { name: t('objection.label') })).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(within(panel).getByRole('heading', { level: 2, name: t('title') }));
  });
});

describe.each(['cs', 'en'])('#679: the objection without an answer, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  const object = async () => {
    await renderProfile();
    fireEvent.click(await screen.findByRole('checkbox', { name: (n) => n.startsWith(t('objection.label')) }));
  };

  it('a refusal stays a refusal', async () => {
    save = () => problem(403, 'NOT_PERMITTED');
    await object();
    await saying('objection.failed');
  });

  it('an outage does not say that the change was not saved', async () => {
    save = () => problem(503, 'SERVICE_UNAVAILABLE');
    await object();
    await saying('objection.unknown');
    expect(screen.queryByText(t('objection.failed').split(/(?<=\.) /)[0]!)).toBeNull();
    expect(announced).toEqual([]);
  });

  it('a lost answer of a saved objection is read and said as saved, and the collectors are told', async () => {
    save = ({ objection }) => {
      data = () => json(learningData({ objection: { objection, since: '2026-12-11T08:30:00Z' } }));
      throw new TypeError('Failed to fetch');
    };
    await object();
    await saying('objection.saved');
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(announced).toEqual([true]);
  });

  it('offline says that nothing was sent, sends nothing also later and shows what is stored', async () => {
    await renderProfile();
    const box = await screen.findByRole<HTMLInputElement>('checkbox');
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    // React Query keeps what the page last heard: the next test is online again, however this one ends.
    onTestFinished(() => void window.dispatchEvent(new Event('online')));
    fireEvent.click(box);
    await saying('objection.offline');
    expect(box.checked).toBe(false);
    onLine.mockRestore();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // Back online: the sentence about no connection is not true any more.
    expect(screen.queryByText(t('objection.offline').split(/(?<=\.) /)[0]!)).toBeNull();
    expect(requests(PREFS, 'PUT')).toHaveLength(0);
    expect(announced).toEqual([]);
  });

  it('a press while the lost change is still being read sends nothing', async () => {
    let answer = (_: Response) => {};
    save = () => {
      data = () => new Promise<Response>((resolve) => (answer = resolve));
      throw new TypeError('Failed to fetch');
    };
    await object();
    await vi.waitFor(() => expect(calls.filter((c) => c.path === DATA)).toHaveLength(2));
    save = ({ objection }) => json({ objection, since: null });
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => {
      answer(json(learningData()));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    await saying('objection.unknown');
  });
});
