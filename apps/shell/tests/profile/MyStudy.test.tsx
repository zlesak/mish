// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeApi, json, problem, studySummary } from '../dashboard/fake-api';
import { freshAuth, tokensFor } from '../auth';

// "Moje studium" in the profile (AN-6, ADR 0008 R76): the summary the API sends, shown as sections and a table, in a tone
// that helps and never judges. The page holds no privacy logic – it shows what the API gives (thresholds are the
// server's, AN-032/AN-033) – so these tests feed it the shapes the server may send and read what a student reads.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
const locales = path.resolve(import.meta.dirname, '../../../../packages/i18n/locales');

let i18n: I18n;
let body: () => Response;
const api = fakeApi({ '/api/analytics/me/summary': () => body() });

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
beforeEach(() => {
  body = () => json(studySummary());
  vi.resetModules();
  vi.stubGlobal('fetch', api.spy);
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
  vi.unstubAllGlobals();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`study:${key}`, values);
/** Percentages are written with a no-break space (Intl); a test reads them with a plain one. */
const plain = (text: string | null | undefined) => (text ?? '').replaceAll('\u00a0', ' ');

async function renderProfile(roles: string[] = ['student']) {
  const setup = await freshAuth(tokensFor('bart-sub', roles, 'Bart'));
  vi.stubGlobal('fetch', api.spy);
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

const chapterTip = { kind: 'chapter', quizId: 'q1', chapterId: 'c1', chapterName: 'Mozek' };
const areaTip = {
  kind: 'model-area',
  quizId: 'q1',
  area: { modelId: 'm1', modelName: 'Model mozku', areaName: 'Lalok čelní' },
};

describe('Moje studium in the profile (AN-6)', () => {
  it('a student gets the section between the name and the settings; the one request carries no user id', async () => {
    await renderProfile();
    const study = await section();
    expect(within(study).getByRole('heading', { level: 2, name: t('title') })).toBeTruthy();
    expect(within(study).getByText(t('lead'))).toBeTruthy();
    // "Data o mém učení" (AN-8) is its own lazy chunk: wait for it before reading the order, or a slow runner sees 3
    await screen.findByRole('heading', { level: 2, name: i18n.t('profile:data.title') });
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      t('title'),
      i18n.t('profile:groups.title'),
      i18n.t('profile:data.title'),
      i18n.t('profile:settings'),
    ]);
    await vi.waitFor(() => expect(api.requests('/api/analytics/me/summary')).toHaveLength(1));
    expect([...api.requests('/api/analytics/me/summary')[0]!.searchParams.keys()]).toEqual([]);
  });

  it('a teacher or an admin has no section and no request: their own use leaves no learning records (AN-012)', async () => {
    for (const roles of [
      ['student', 'teacher'],
      ['student', 'admin'],
    ]) {
      await renderProfile(roles);
      await screen.findByRole('heading', { level: 1 });
      expect(screen.queryByRole('region', { name: t('title') })).toBeNull();
      cleanup();
    }
    expect(api.requests('/api/analytics/me/summary')).toHaveLength(0);
  });

  it('#666: the tips come first, then the counts and the results', async () => {
    body = () => json(studySummary());
    await renderProfile();
    const study = await section();
    await within(study).findByRole('heading', { level: 3, name: t('reading.title') });
    expect(
      within(study)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([t('tips.title'), t('reading.title'), t('results.title')]);
  });

  it('reading: both counts as a list of terms, or an invitation to start with a link when there is nothing yet', async () => {
    body = () => json(studySummary({ chapters: { inProgress: 3, completed: 2 } }));
    await renderProfile();
    const reading = within(await section()).getByRole('region', { name: t('reading.title') });
    expect(await within(reading).findByText(t('reading.inProgress'))).toBeTruthy();
    const terms = within(reading)
      .getAllByRole('term')
      .map((el) => [el.textContent, el.nextElementSibling?.textContent]);
    expect(terms).toEqual([
      [t('reading.inProgress'), '3'],
      [t('reading.completed'), '2'],
    ]);
    cleanup();
    body = () => json(studySummary());
    await renderProfile();
    const empty = within(await section()).getByRole('region', { name: t('reading.title') });
    expect(await within(empty).findByText(t('reading.empty'))).toBeTruthy();
    expect(
      within(empty)
        .getByRole('link', { name: t('reading.emptyAction') })
        .getAttribute('href'),
    ).toBe('/chapters');
  });

  it('tips: "Zopakujte si kapitolu" and "Prohlédněte si oblast", each a link that says which row it belongs to', async () => {
    body = () => json(studySummary({ recommendations: [chapterTip, areaTip] }));
    await renderProfile();
    const tips = within(await section()).getByRole('region', { name: t('tips.title') });
    expect(await within(tips).findByText(t('tips.chapter', { name: 'Mozek' }))).toBeTruthy();
    expect(within(tips).getByText(t('tips.area', { area: 'Lalok čelní', model: 'Model mozku' }))).toBeTruthy();
    const chapter = within(tips).getByRole('link', {
      name: t('tips.linkLabel', { action: t('tips.chapterAction'), name: 'Mozek' }),
    });
    expect(chapter.getAttribute('href')).toBe('/chapters/c1');
    const model = within(tips).getByRole('link', {
      name: t('tips.linkLabel', { action: t('tips.areaAction'), name: 'Model mozku' }),
    });
    expect(model.getAttribute('href')).toMatch(/^\/models\/m1\?area=./);
    // the visible text starts the accessible name (WCAG 2.5.3)
    expect(chapter.getAttribute('aria-label')!.startsWith(chapter.textContent!)).toBe(true);
  });

  it('AN-032: a weak spot without areas (the quiz does not show correct answers) names no area and no model, only the result', async () => {
    body = () =>
      json(
        studySummary({
          weakSpots: [
            { quizId: 'q1', quizName: 'Kvíz o mozku', percentage: 45.5, chapterId: 'c1', chapterName: 'Mozek' },
          ],
          recommendations: [chapterTip],
          quizAverages: [{ quizId: 'q1', quizName: 'Kvíz o mozku', own: 45.5, cohort: null }],
        }),
      );
    await renderProfile();
    const weak = within(await section()).getByRole('region', { name: t('weak.title') });
    expect(await within(weak).findByText('Kvíz o mozku')).toBeTruthy();
    expect(
      within(weak).getByText((text) => plain(text) === plain(t('weak.result', { percentage: '46 %' }))),
    ).toBeTruthy();
    expect(within(weak).queryByText(/Oblasti k procvičení/)).toBeNull();
    expect(
      within(weak)
        .getByRole('link', { name: /Kvíz o mozku/ })
        .getAttribute('href'),
    ).toBe('/quizzes/q1');
    expect(within(weak).getByText(t('weak.intro'))).toBeTruthy();
  });

  it('a weak spot with areas lists them with their model', async () => {
    body = () =>
      json(
        studySummary({
          weakSpots: [
            {
              quizId: 'q1',
              quizName: 'Kvíz o mozku',
              percentage: 79.6,
              passPercent: 80,
              areas: [
                { modelId: 'm1', modelName: 'Model mozku', areaName: 'Lalok čelní' },
                { modelId: 'm1', modelName: 'Model mozku', areaName: 'Mozeček' },
              ],
            },
          ],
        }),
      );
    await renderProfile();
    const weak = within(await section()).getByRole('region', { name: t('weak.title') });
    const areas = t('weak.areas', {
      areas: [
        t('weak.area', { area: 'Lalok čelní', model: 'Model mozku' }),
        t('weak.area', { area: 'Mozeček', model: 'Model mozku' }),
      ].join(', '),
    });
    expect(await within(weak).findByText(new RegExp(areas.replaceAll('(', '\\(').replaceAll(')', '\\)')))).toBeTruthy();
    expect(plain(weak.textContent)).toContain(plain(t('weak.result', { percentage: '79 %' })));
  });

  it('results: a table with a caption; the average only as a 5-point band, "Zatím málo dat" below 5 students; never a rank', async () => {
    body = () =>
      json(
        studySummary({
          quizAverages: [
            { quizId: 'q1', quizName: 'Kvíz o mozku', own: 79.6, passPercent: 80, cohort: 70 },
            { quizId: 'q2', quizName: 'Kvíz o srdci', own: 90, cohort: null },
          ],
        }),
      );
    await renderProfile();
    const results = within(await section()).getByRole('region', { name: t('results.title') });
    const table = await within(results).findByRole('table', { name: t('results.caption') });
    const rows = within(table).getAllByRole('row').slice(1);
    const cells = rows.map((row) =>
      within(row)
        .getAllByRole('cell')
        // The value; the heading before it is for the eye only (the list of pairs, #666).
        .map((c) => plain(c.lastElementChild!.textContent)),
    );
    expect(cells).toEqual([
      ['79 %', plain(t('results.band', { from: 70, to: 75 }))],
      ['90 %', t('results.fewData')],
    ]);
    expect(within(table).getByRole('rowheader', { name: 'Kvíz o mozku' })).toBeTruthy();
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual([t('results.quiz'), t('results.own'), t('results.cohort')]);
    expect(within(results).getByText(t('results.hint'))).toBeTruthy();
    expect(results.textContent).not.toMatch(/pořadí:|percentil:|rank/i);
  });

  it('#666: the table keeps its roles when it is drawn as pairs, and each value carries its heading for the eye', async () => {
    body = () => json(studySummary({ quizAverages: [{ quizId: 'q1', quizName: 'Mozek', own: 45, cohort: 60 }] }));
    await renderProfile();
    const table = await within(await section()).findByRole('table', { name: t('results.caption') });
    expect(table.getAttribute('role')).toBe('table');
    for (const row of table.querySelectorAll('tr')) expect(row.getAttribute('role')).toBe('row');
    expect([...table.querySelectorAll('thead, tbody')].map((g) => g.getAttribute('role'))).toEqual([
      'rowgroup',
      'rowgroup',
    ]);
    const labels = [...table.querySelectorAll('tbody td > [aria-hidden="true"]')].map((label) => label.textContent);
    expect(labels).toEqual([t('results.own'), t('results.cohort')]);
  });

  it('the table scrolls inside its own box, so a narrow screen (320 px) never scrolls the page sideways', async () => {
    body = () => json(studySummary({ quizAverages: [{ quizId: 'q1', quizName: 'Kvíz', own: 50, cohort: null }] }));
    await renderProfile();
    const table = await within(await section()).findByRole('table');
    const box = table.parentElement!;
    expect(box.className).toMatch(/scroll/);
    // a keyboard user can scroll it (axe scrollable-region-focusable), and it has a name
    expect(box.getAttribute('tabindex')).toBe('0');
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-labelledby')).toBe(table.querySelector('caption')!.id);
    expect(table.querySelector('caption')!.id).not.toBe('');
  });

  it('three empty states, each encouraging: nothing finished yet, everything at 60 % or more, tips not possible', async () => {
    await renderProfile();
    expect(await within(await section()).findByText(t('tips.emptyNone'))).toBeTruthy();
    expect(screen.getByText(t('results.empty'))).toBeTruthy();
    expect(screen.queryByRole('region', { name: t('weak.title') })).toBeNull();
    cleanup();
    body = () => json(studySummary({ quizAverages: [{ quizId: 'q1', quizName: 'Kvíz', own: 88, cohort: null }] }));
    await renderProfile();
    expect(await within(await section()).findByText(t('tips.emptyGood'))).toBeTruthy();
    cleanup();
    body = () =>
      json(
        studySummary({
          weakSpots: [{ quizId: 'q1', quizName: 'Kvíz', percentage: 40 }],
          quizAverages: [{ quizId: 'q1', quizName: 'Kvíz', own: 40, cohort: null }],
        }),
      );
    await renderProfile();
    expect(await within(await section()).findByText(t('tips.emptyNoTip'))).toBeTruthy();
  });

  it("a failed request is the section's own error with a retry; the rest of the profile stays", async () => {
    body = () => problem(500);
    await renderProfile();
    const study = await section();
    const alert = await within(study).findByRole('alert');
    expect(alert.textContent).toContain(t('error.title'));
    expect(screen.getByRole('heading', { level: 2, name: i18n.t('profile:settings') })).toBeTruthy();
    body = () => json(studySummary({ chapters: { inProgress: 1, completed: 0 } }));
    fireEvent.click(within(study).getByRole('button', { name: t('error.retry') }));
    expect(await within(study).findByText(t('reading.inProgress'))).toBeTruthy();
    expect(within(study).queryByRole('alert')).toBeNull();
  });

  it('the texts do not judge: no word of the tone the plan forbids, in cs and en', async () => {
    for (const lng of ['cs', 'en']) {
      // the VALUES (a key may be called `weak`, a text may not say it)
      const values: string[] = [];
      const walk = (node: unknown): void =>
        typeof node === 'string' ? void values.push(node) : Object.values(node as object).forEach(walk);
      walk(JSON.parse(readFileSync(path.join(locales, lng, 'study.json'), 'utf8')));
      expect(values.length).toBeGreaterThan(30);
      expect(values.join('\n')).not.toMatch(/slab[ýáé]|špatn|neúspěš|selhal|weak|poor|fail|bad/i);
    }
  });
});

describe('#441 a successful "Zkusit znovu" keeps the keyboard in the section', () => {
  it('a retry pressed from the keyboard moves the focus to the heading of the section, not to the page', async () => {
    body = () => problem(500);
    await renderProfile();
    const panel = await section();
    expect(await within(panel).findByText(t('error.title'))).toBeTruthy();
    body = () => json(studySummary({ chapters: { inProgress: 1, completed: 0 } }));
    const retry = within(panel).getByRole('button', { name: t('error.retry') });
    // Enter on a focused button: the browser's click with the focus on it.
    retry.focus();
    fireEvent.click(retry);
    expect(await within(panel).findByText(t('reading.inProgress'))).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(within(panel).getByRole('heading', { level: 2, name: t('title') }));
  });
});
