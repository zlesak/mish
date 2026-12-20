// @vitest-environment jsdom
// The heatmap of area selections in the model detail (PV-9, #326, ADR 0009 R90; AN-066, AN-067): for whoever manages
// the model, behind a switch (nothing is fetched until it is on); the map layer and the table show the same cells; below
// 5 students "Zatím málo dat" and no number; another teacher has no section and nothing is fetched.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { tokenValues } from '@mish/tokens';
import { contrastRatio } from '@mish/tokens/wcag';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';
import { fakeApi, json } from '../test/fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const model = (ownerId: string, otherTextures = TEXTURES) => ({
  id: 'm1',
  name: 'Lebka',
  state: 'published',
  processingState: 'ready',
  ownerId,
  version: 2,
  mainTexture: { id: 'tx-main', name: 'Hlavní', textureFileId: 'f-main', isPrimary: true },
  otherTextures,
});
const TEXTURES = [
  {
    id: 'tx-oblasti',
    name: 'Oblasti',
    textureFileId: 'f-oblasti',
    isPrimary: false,
    areas: [{ areaId: 'a-lalok', color: '#ff0000', name: 'Lalok' }],
  },
  { id: 'tx-cevy', name: 'Cévy', textureFileId: 'f-cevy', isPrimary: false, areas: [] },
];
let owner = 'alice-sub';
let textures: (typeof TEXTURES)[number][] = TEXTURES;
let heatmap: () => Response;
const { api, calls } = fakeApi({
  'GET /api/models/m1': () => json(model(owner, textures)),
  'GET /api/models/m1/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'GET /api/analytics/models/m1/problem-areas': () => json({ modelId: 'm1', quizCount: 0, areas: [] }),
  'GET /api/analytics/models/m1/selection-heatmap': () => heatmap(),
  'GET /api/models/m1/files/f-oblasti': () => new Response(new Blob(['x'], { type: 'image/png' })),
  'GET /api/models/m1/files/f-cevy': () => new Response(new Blob(['x'], { type: 'image/png' })),
});

// Counts come only in bands (round 3, DEVCR-PV-9 MAJOR-1), higher band first as the server orders them.
const bandOf = (i: number) => (i < 5 ? '50+' : i < 10 ? '20-49' : i < 15 ? '10-19' : '5-9');
const cells = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ x: i % 32, y: Math.floor(i / 32), learners: bandOf(i), areaId: null }));
const sufficient = (count = 25) => ({
  modelId: 'm1',
  textureId: 'tx-oblasti',
  modelVersion: 2,
  grid: 32,
  lastDay: '2026-12-13',
  learnerCount: '50+',
  cells: cells(count),
});
/** How the UI writes a band: an en dash, as Czech typesetting wants a range. */
const label = (band: string) => band.replace('-', '–');

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
  api.mockClear();
  owner = 'alice-sub';
  textures = TEXTURES;
});
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`analytics:${key}`, values);
const heatmapCalls = () =>
  api.mock.calls
    .map(([u]) => new URL(String(u), 'https://app'))
    .filter((u) => u.pathname === '/api/analytics/models/m1/selection-heatmap');

async function switchOn() {
  const toggle = await screen.findByRole('button', { name: t('heatmap.show') });
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
}

describe('SelectionHeatmap in the model detail', () => {
  it('nothing is fetched until the switch is on; then the first areas texture', async () => {
    heatmap = () => json(sufficient(3));
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { level: 2, name: t('heatmap.title') });
    expect(heatmapCalls()).toHaveLength(0);
    await switchOn();
    await screen.findByRole('table', { name: t('heatmap.caption') });
    const [url] = heatmapCalls();
    expect(url?.searchParams.get('textureId')).toBe('tx-oblasti');
    expect(url?.searchParams.has('quizId')).toBe(false);
  });

  it('the map layer and the table show the same cells: the busiest 20 first, all of them behind "show all"', async () => {
    // DEVCR-PV-9 MINOR-1 (WCAG 1.1.1): the layer is aria-hidden and draws every cell, so every cell must be reachable
    // in the table, and the alt text must not promise more than the table holds.
    heatmap = () => json(sufficient(25));
    // jsdom has no blob: URLs; with one the picture (and its alt) is drawn.
    Object.assign(URL, { createObjectURL: () => 'blob:https://app/texture', revokeObjectURL: () => undefined });
    const { container } = render(remote(i18n, '/models/m1'));
    await switchOn();
    const table = await screen.findByRole('table', { name: t('heatmap.caption') });
    const tableRows = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => [...r.querySelectorAll('th, td')].map((c) => c.textContent));
    expect(tableRows()).toHaveLength(20);
    expect(screen.getByText(t('heatmap.shown', { shown: 20, total: 25 }))).toBeTruthy();
    const layer = container.querySelector('svg[data-heatmap-layer]');
    expect(layer?.getAttribute('aria-hidden')).toBe('true');
    const rects = [...(layer?.querySelectorAll('rect[data-cell]') ?? [])];
    expect(rects).toHaveLength(25);
    const fromLayer = rects.map((r) => {
      const [x, y] = r.getAttribute('data-cell')!.split(',').map(Number);
      return [t('heatmap.positionValue', { column: x! + 1, row: 32 - y! }), r.getAttribute('data-learners')];
    });
    expect(fromLayer.slice(0, 6).map((r) => r[1])).toEqual(['50+', '50+', '50+', '50+', '50+', '20–49'].map(label));
    expect(tableRows().map((r) => [r[0], r[2]])).toEqual(fromLayer.slice(0, 20));
    const all = screen.getByRole('button', { name: t('heatmap.showAll', { total: 25 }) });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    expect(all.getAttribute('aria-controls')).toBe(table.id);
    fireEvent.click(all);
    expect(all.getAttribute('aria-expanded')).toBe('true');
    // Now the table is exactly the layer: every cell, same position and students, same order.
    expect(tableRows().map((r) => [r[0], r[2]])).toEqual(fromLayer);
    expect(screen.queryByText(t('heatmap.shown', { shown: 20, total: 25 }))).toBeNull();
    // The picture's alt names the table as holding all the cells, which is now true.
    expect(await screen.findByRole('img', { name: t('heatmap.mapAlt', { name: 'Oblasti' }) })).toBeTruthy();
    // The drawn square sits where the picture has the cell: v grows upwards (row 31 − y from the top).
    expect(rects[0]!.getAttribute('x')).toBe('0');
    expect(rects[0]!.getAttribute('y')).toBe('31');
    expect(screen.getByText(t('heatmap.learners', { band: '50+' }))).toBeTruthy();
    // Only the last day counted, as a date (the daily cut-off); never a time.
    expect(screen.getByText(t('heatmap.lastDay', { date: '13. 12. 2026' }))).toBeTruthy();
    expect(screen.getByText(t('heatmap.legend', { min: '5–9', max: '50+' }))).toBeTruthy();
    // Stronger band, stronger colour.
    const opacity = (i: number) => Number(rects[i]!.getAttribute('fill-opacity'));
    expect(opacity(0)).toBeGreaterThan(opacity(5));
    expect(opacity(5)).toBeGreaterThan(opacity(10));
    expect(opacity(10)).toBeGreaterThan(opacity(15));
    // The students column holds bands only, never an exact number.
    for (const row of tableRows()) expect(row[2]).toMatch(/^(5–9|10–19|20–49|50\+)$/);
  });

  it.each(['light', 'dark'] as const)(
    'every cell is ringed by a dark edge and a light line over it: 3:1 on a pure red texture in %s mode (#387)',
    async (mode) => {
      // WCAG 1.4.11: a cell over a red area used to blend in (~1.24:1, fill only). One of the two lines always borders
      // the texture, whatever its colour; the halos come after every cell, so no neighbour's edge covers them.
      heatmap = () => json(sufficient(3));
      const { container } = render(remote(i18n, '/models/m1'));
      await switchOn();
      await screen.findByRole('table', { name: t('heatmap.caption') });
      const layer = container.querySelector('svg[data-heatmap-layer]')!;
      // DEVCR-387 MAJOR-1: at 1x the lines fell between pixels and were painted blurred (no pair at 3:1 on screen);
      // crisp edges paint them in the token colours themselves.
      expect(layer.getAttribute('shape-rendering')).toBe('crispEdges');
      const drawn = [...layer.querySelectorAll('rect')];
      const cellRects = drawn.filter((r) => r.hasAttribute('data-cell'));
      const halos = drawn.filter((r) => r.hasAttribute('data-halo'));
      expect(cellRects).toHaveLength(3);
      expect(halos.map((r) => [r.getAttribute('x'), r.getAttribute('y')])).toEqual(
        cellRects.map((r) => [r.getAttribute('x'), r.getAttribute('y')]),
      );
      expect(drawn.indexOf(halos[0]!)).toBeGreaterThan(drawn.indexOf(cellRects.at(-1)!));
      const stroke = (r: Element) => {
        const value = (r as SVGElement).style.getPropertyValue('stroke');
        const token = /^var\(--mish-(color-[a-z-]+)\)$/.exec(value)?.[1];
        const hex = token && tokenValues[mode][token as keyof (typeof tokenValues)[typeof mode]];
        if (typeof hex !== 'string') throw new Error(`stroke ${value} is not a colour token`);
        return hex;
      };
      const width = (r: Element) => Number((r as SVGElement).style.getPropertyValue('stroke-width'));
      for (const [i, cell] of cellRects.entries()) {
        const halo = halos[i]!;
        // Exactly the tokens proved at 3:1 on any texture colour (packages/tokens/tests/highlight.test.ts), not just
        // any colour that happens to pass on red (DEVCR-387 MINOR-1: a red edge passed here, fails on a red-ish one).
        expect((cell as SVGElement).style.getPropertyValue('stroke')).toBe('var(--mish-color-heat-edge)');
        expect((halo as SVGElement).style.getPropertyValue('stroke')).toBe('var(--mish-color-heat-halo)');
        expect(halo.getAttribute('fill')).toBe('none');
        // The edge shows on both sides of the halo; both keep their width however large the picture is drawn.
        expect(width(cell)).toBeGreaterThan(width(halo) + 1);
        expect(width(halo)).toBeGreaterThanOrEqual(1);
        for (const r of [cell, halo]) expect(r.getAttribute('vector-effect')).toBe('non-scaling-stroke');
        const best = Math.max(contrastRatio(stroke(cell), '#ff0000'), contrastRatio(stroke(halo), '#ff0000'));
        expect(best).toBeGreaterThanOrEqual(3);
        // The two lines also tell apart from each other.
        expect(contrastRatio(stroke(cell), stroke(halo))).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it('the legend names the scale the cells use in both modes: opacity, not lightness (#387)', async () => {
    // In dark mode a fainter cell is darker, so "lighter = fewer" was wrong there; the opacity grows with the band.
    heatmap = () => json(sufficient(20));
    const { container } = render(remote(i18n, '/models/m1'));
    await switchOn();
    const legend = await screen.findByText(t('heatmap.legend', { min: '5–9', max: '50+' }));
    expect(legend.textContent).toMatch(/průhlednější méně, sytější více/);
    expect(legend.textContent).not.toMatch(/světlejší/);
    const opacity = [...container.querySelectorAll('rect[data-cell]')].map((r) =>
      Number(r.getAttribute('fill-opacity')),
    );
    expect(opacity[0]).toBeGreaterThan(opacity.at(-1)!);
  });

  it('up to 20 cells the table already has them all: no "show all"', async () => {
    heatmap = () => json(sufficient(20));
    const { container } = render(remote(i18n, '/models/m1'));
    await switchOn();
    const table = await screen.findByRole('table', { name: t('heatmap.caption') });
    expect(within(table).getAllByRole('row')).toHaveLength(21);
    expect(container.querySelectorAll('svg[data-heatmap-layer] rect[data-cell]')).toHaveLength(20);
    expect(screen.queryByRole('button', { name: t('heatmap.showAll', { total: 20 }) })).toBeNull();
  });

  it('below 5 students "Zatím málo dat": no count, no table, no layer', async () => {
    heatmap = () => json({ ...sufficient(0), learnerCount: null });
    const { container } = render(remote(i18n, '/models/m1'));
    await switchOn();
    expect(await screen.findByText(t('heatmap.insufficient.title'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('heatmap.caption') })).toBeNull();
    expect(container.querySelector('svg[data-heatmap-layer]')).toBeNull();
    const section = screen.getByRole('region', { name: t('heatmap.title') });
    // No number of students anywhere but the fixed texts (the threshold 5, the grid 32 × 32).
    const rest = section.textContent!.replace(t('heatmap.intro'), '').replace(t('heatmap.insufficient.text'), '');
    expect(rest).not.toMatch(/\d/);
  });

  it('enough students but no cell of 5 says so, without a table', async () => {
    heatmap = () => json({ ...sufficient(0), learnerCount: '5-9' });
    render(remote(i18n, '/models/m1'));
    await switchOn();
    expect(await screen.findByText(t('heatmap.noCells'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('heatmap.caption') })).toBeNull();
  });

  it('another areas texture is chosen in a labelled select and asked for by its id', async () => {
    heatmap = () => json(sufficient(1));
    render(remote(i18n, '/models/m1'));
    await switchOn();
    const select = await screen.findByRole('combobox', { name: t('heatmap.texture') });
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Oblasti', 'Cévy']);
    fireEvent.change(select, { target: { value: 'tx-cevy' } });
    await vi.waitFor(() => expect(heatmapCalls().map((u) => u.searchParams.get('textureId'))).toContain('tx-cevy'));
  });

  it('a failure shows the error text, no table', async () => {
    heatmap = () => json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    render(remote(i18n, '/models/m1'));
    await switchOn();
    expect(await screen.findByText(t('heatmap.error'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: t('heatmap.caption') })).toBeNull();
  });

  it('a model without an areas texture has no section (picks happen only on areas textures)', async () => {
    textures = [];
    heatmap = () => json(sufficient(1));
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { name: t('areas.title') });
    expect(screen.queryByRole('heading', { name: t('heatmap.title') })).toBeNull();
  });

  it("another teacher's model: no section and no request", async () => {
    owner = 'dana-sub';
    heatmap = () => json(sufficient(1));
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { level: 1, name: 'Lebka' });
    expect(screen.queryByRole('heading', { name: t('heatmap.title') })).toBeNull();
    expect(calls('GET', '/api/analytics/models/m1/selection-heatmap')).toBe(0);
  });
});
