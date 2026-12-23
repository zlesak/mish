// @vitest-environment jsdom
// "Problémové oblasti" (AN-5, AN-028): the table the API's areas make, a name-less area (gone from the model) said so,
// one row per area id (AN-065), bars that repeat a number the table has, the empty and error states, and who is
// offered it in the detail (the owner teacher; another teacher and a student not, and nothing is fetched).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const model = (ownerId: string) => ({
  id: 'm1',
  name: 'Lebka',
  state: 'published',
  processingState: 'ready',
  ownerId,
  version: 2,
});
let owner = 'alice-sub';
let areas: () => Response;
const { api, calls } = fakeApi({
  'GET /api/models/m1': () => json(model(owner)),
  'GET /api/models/m1/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'GET /api/analytics/models/m1/problem-areas': () => areas(),
});

const result = {
  modelId: 'm1',
  quizCount: 2,
  areas: [
    { areaId: 'a-lalok', areaName: 'Lalok', answerCount: 40, errorShare: 0.75 },
    { areaId: 'a-gone', areaName: null, answerCount: 8, errorShare: 0.5 },
  ],
};

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => {
  cleanup();
  api.mockClear();
  owner = 'alice-sub';
});
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`analytics:${key}`, values);

describe('ProblemAreas in the model detail', () => {
  it('the owner sees the areas by share of mistakes: name, answers, share; a gone area is said so', async () => {
    areas = () => json(result);
    render(remote(i18n, '/models/m1'));
    const table = await screen.findByRole('table', { name: t('areas.caption') });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Lalok')).toBeTruthy();
    expect(within(rows[0]!).getByText('40')).toBeTruthy();
    expect(within(rows[0]!).getByText(/75\s?%/)).toBeTruthy();
    expect(within(rows[1]!).getByText(t('areas.unknownArea'))).toBeTruthy();
    expect(screen.getByText(t('areas.quizzes', { count: 2 }))).toBeTruthy();
  });

  // #681: a question left unanswered counts (as a mistake), so the column must not call them answers.
  it('#681: says what it counts: questions asked, and wrong or unanswered ones', async () => {
    areas = () => json(result);
    render(remote(i18n, '/models/m1'));
    const table = await screen.findByRole('table', { name: t('areas.caption') });
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((head) => head.textContent);
    expect(heads.slice(1, 3)).toEqual(['Zadáno otázek', 'Chybně nebo bez odpovědi']);
    expect(screen.getByText(/Otázka bez odpovědi se počítá jako chyba\./)).toBeTruthy();
  });

  it('#320: the table scrolls in a region named by its caption that the keyboard reaches', async () => {
    areas = () => json(result);
    render(remote(i18n, '/models/m1'));
    const table = await screen.findByRole('table', { name: t('areas.caption') });
    const region = screen.getByRole('region', { name: t('areas.caption') });
    expect(region.contains(table)).toBe(true);
    expect(region.tabIndex).toBe(0);
  });

  it('every bar repeats a number of the table and is hidden from assistive technology', async () => {
    areas = () => json(result);
    render(remote(i18n, '/models/m1'));
    const table = await screen.findByRole('table', { name: t('areas.caption') });
    const meters = [...table.querySelectorAll('meter')];
    expect(meters.map((m) => m.getAttribute('value'))).toEqual(['0.75', '0.5']);
    for (const m of meters) expect(m.getAttribute('aria-hidden')).toBe('true');
  });

  it('no answers yet is an empty state, not an empty table', async () => {
    areas = () => json({ modelId: 'm1', quizCount: 0, areas: [] });
    render(remote(i18n, '/models/m1'));
    expect(await screen.findByText(t('areas.empty.title'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('areas.caption') })).toBeNull();
  });

  it('a failure shows the error text, no table', async () => {
    areas = () => json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    render(remote(i18n, '/models/m1'));
    expect(await screen.findByText(t('areas.error'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('areas.caption') })).toBeNull();
  });

  it("another teacher's model: no section and no request (they may see the model, not its analytics)", async () => {
    owner = 'dana-sub';
    areas = () => json(result);
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { level: 1, name: 'Lebka' });
    expect(screen.queryByRole('heading', { name: t('areas.title') })).toBeNull();
    expect(calls('GET', '/api/analytics/models/m1/problem-areas')).toBe(0);
  });
});
