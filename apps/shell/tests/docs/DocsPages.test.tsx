// @vitest-environment jsdom
// The documentation pages (#60, M2-13): overview with search, area filter and cards by role; a guide with numbered
// steps and figures; what a student does not get (DOC). The manifest and guides are served from memory.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { areaLabel } from '../../src/docs/DocsOverviewPage';
import DocsRoutes from '../../src/docs/DocsRoutes';
import { docsAreas, type DocsEntry, type DocsGuide } from '../../src/docs/guide';

/** null = anonymous (no user, never calls the API). */
let roles: string[] | null = ['student'];
vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  useAuth: () => ({ user: roles ? { id: 'u', name: 'U', roles } : undefined }),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock('../../src/layout/ShellPage', () => ({
  ShellPage: ({ title, children }: { title: string; children: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock('../../src/errors/NotFoundPage', () => ({ NotFoundPage: () => <h1>404</h1> }));

const entry = (id: string, title: string, over: Partial<DocsEntry> = {}): DocsEntry => ({
  id,
  title,
  area: 'chapter',
  roles: [],
  summary: `Popis ${title}`,
  status: 'ready',
  ...over,
});
/** The shell's static manifest: public guides only (M2-14a). */
const manifest: DocsEntry[] = [
  entry('chapter-find', 'Jak najít kapitolu'),
  entry('model-view', 'Zobrazit model', { area: 'model' }),
];
/** The API's store: role guides, served only to a caller with a role (the fake below applies the rule). */
const roleManifest: DocsEntry[] = [
  entry('chapter-create', 'Vytvořit kapitolu', { roles: ['teacher', 'admin'] }),
  entry('chapter-edit', 'Upravit kapitolu', { roles: ['teacher'] }),
  entry('model-edit', 'Upravit model', { area: 'model', roles: ['teacher'], status: 'planned' }),
];
const guides: Record<string, DocsGuide> = {
  'chapter-find': {
    id: 'chapter-find',
    title: 'Jak najít kapitolu',
    area: 'chapter',
    roles: [],
    blocks: [
      {
        id: 'a',
        type: 'list',
        data: { style: 'ordered', meta: { start: 2 }, items: [{ content: 'Krok <b>dva</b>', items: [] }] },
      },
      { id: 'b', type: 'image', data: { file: { url: '/docs/img/x.webp' }, alt: 'Seznam kapitol', caption: 'Výpis' } },
    ],
  },
};
const roleGuides: Record<string, DocsGuide> = {
  'chapter-create': {
    id: 'chapter-create',
    title: 'Vytvořit kapitolu',
    area: 'chapter',
    roles: ['teacher', 'admin'],
    blocks: [{ id: 'a', type: 'paragraph', data: { text: 'Postup tvorby' } }],
  },
  'chapter-edit': {
    id: 'chapter-edit',
    title: 'Upravit kapitolu',
    area: 'chapter',
    roles: ['teacher'],
    blocks: [
      { id: 'a', type: 'paragraph', data: { text: 'Postup úprav' } },
      {
        id: 'b',
        type: 'image',
        data: { file: { url: '/api/docs/images/chapter-edit-form.webp' }, alt: 'Editor kapitoly', caption: 'Editor' },
      },
    ],
  },
};
const readable = (g: { roles: string[] }) => g.roles.some((r) => (roles ?? []).includes(r));
const problem = (status: number) =>
  new Response(
    JSON.stringify({ type: 'x', title: 'x', status, code: status === 401 ? 'UNAUTHENTICATED' : 'NOT_FOUND' }),
    {
      status,
      headers: { 'Content-Type': 'application/problem+json' },
    },
  );
let listFails = false;
/** A broken server that ignores the roles (the page must still not show a guide of another role). */
let leak = false;
const fetchMock = vi.fn(async (input: string | URL) => {
  const url = String(input);
  if (url.startsWith('/api/')) {
    if (roles === null) return problem(401);
    if (url === '/api/docs/guides')
      return listFails ? problem(503) : Response.json(leak ? roleManifest : roleManifest.filter(readable));
    const guide = /^\/api\/docs\/guides\/(.+)$/.exec(url)?.[1];
    if (guide !== undefined) {
      const g = roleGuides[guide];
      return g && (leak || readable(g)) ? Response.json(g) : problem(404);
    }
    const image = /^\/api\/docs\/images\/(.+)$/.exec(url)?.[1];
    const owner = Object.values(roleGuides).find((g) => JSON.stringify(g.blocks).includes(`/api/docs/images/${image}`));
    return owner && readable(owner) ? new Response(new Blob(['webp'], { type: 'image/webp' })) : problem(404);
  }
  const body = url === '/docs/index.json' ? manifest : guides[url.replace(/^\/docs\/|\.json$/g, '')];
  return body ? new Response(JSON.stringify(body)) : new Response('', { status: 404 });
});
const apiCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/'));

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['docs'] });
  vi.stubGlobal('fetch', fetchMock);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:docs/${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  fetchMock.mockClear();
  listFails = false;
  leak = false;
});

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'docs', ...options });

// DocsRoutes is imported statically: its code (renderer, text field) loads while the file is collected, not inside the
// first test's 5 s.
async function page(path: string, as: string[] | null = ['student']) {
  roles = as;
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/help" element={<DocsRoutes />} />
          <Route path="/help/:guideId" element={<DocsRoutes />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

const cards = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('overview', () => {
  it('a student sees the guides for everyone, not the teacher-only one and not a planned topic', async () => {
    await page('/help');
    await screen.findByText(t('count', { count: 2 }));
    expect(cards()).toEqual(['Jak najít kapitolu', 'Zobrazit model']);
    expect(screen.getAllByText(t('audience.all'))).toHaveLength(2);
  });

  it('a teacher also sees the teacher guides from the API, marked for teachers; a planned topic stays hidden', async () => {
    await page('/help', ['student', 'teacher']);
    await screen.findByText(t('count', { count: 4 }));
    expect(cards()).toContain('Vytvořit kapitolu');
    const card = screen.getByRole('heading', { level: 2, name: 'Vytvořit kapitolu' }).closest('li')!;
    expect(within(card).getByText(t('audience.teacher'))).toBeTruthy();
    expect(
      within(screen.getByRole('heading', { level: 2, name: 'Jak najít kapitolu' }).closest('li')!).getByText(
        t('audience.all'),
      ),
    ).toBeTruthy();
    expect(cards()).not.toContain('Upravit model');
  });

  it('search narrows the cards (diacritics and case ignored) and says when nothing matches', async () => {
    await page('/help');
    const search = await screen.findByRole('searchbox', { name: t('search.label') });
    fireEvent.change(search, { target: { value: 'NAJIT' } });
    await waitFor(() => expect(cards()).toEqual(['Jak najít kapitolu']));
    expect(screen.getByText(t('count', { count: 1 }))).toBeTruthy();
    fireEvent.change(search, { target: { value: 'xyz' } });
    await screen.findByRole('heading', { level: 2, name: t('noMatch.title') });
  });

  it('the area filter is a group of toggle buttons: pressing "Modely" leaves the model guide', async () => {
    await page('/help');
    const group = await screen.findByRole('group', { name: t('area.label') });
    const models = within(group).getByRole('button', { name: t('area.model') });
    expect(
      within(group)
        .getByRole('button', { name: t('area.all') })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(models);
    expect(models.getAttribute('aria-pressed')).toBe('true');
    expect(cards()).toEqual(['Zobrazit model']);
  });
});

describe('areas', () => {
  it('#488: every docs area has its own label, the course area "Kurzy"', () => {
    const labels = docsAreas.map((area) => areaLabel(t, area));
    expect(new Set(labels).size).toBe(docsAreas.length);
    expect(areaLabel(t, 'course')).toBe(t('area.course'));
    expect(t('area.course')).toBe('Kurzy');
  });
});

describe('guide', () => {
  it('renders numbered steps from the given number, a figure with alt and caption and the next guide', async () => {
    const { container } = await page('/help/chapter-find');
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
    expect(container.querySelector('ol')?.getAttribute('start')).toBe('2');
    expect(screen.getByRole('img', { name: 'Seznam kapitol' }).getAttribute('src')).toBe('/docs/img/x.webp');
    expect(screen.getByText('Výpis').tagName).toBe('FIGCAPTION');
    expect(screen.getByRole('link', { name: /Zobrazit model/ }).getAttribute('href')).toBe('/help/model-view');
    expect(screen.getByText(t('nav.next'))).toBeTruthy();
  });

  it('a student asking for a teacher-only guide gets the 404 page (DOC-007), as for an unknown or unwritten one', async () => {
    for (const id of ['chapter-create', 'nope', 'model-edit', '..%2Fx']) {
      await page(`/help/${id}`);
      await screen.findByRole('heading', { level: 1, name: '404' });
      cleanup();
    }
  });

  it('the teacher gets the teacher-only guide', async () => {
    await page('/help/chapter-create', ['student', 'teacher']);
    await screen.findByRole('heading', { level: 1, name: 'Vytvořit kapitolu' });
    expect(screen.getByText('Postup tvorby')).toBeTruthy();
  });
});

describe('role guides through the API (M2-14a)', () => {
  it('an anonymous visitor sees the public guides and never calls the API', async () => {
    await page('/help', null);
    await screen.findByText(t('count', { count: 2 }));
    expect(cards()).toEqual(['Jak najít kapitolu', 'Zobrazit model']);
    expect(apiCalls()).toEqual([]);
  });

  it('an anonymous visitor asking for a teacher guide gets the 404 page, like a student (the API says 401/404)', async () => {
    await page('/help/chapter-create', null);
    await screen.findByRole('heading', { level: 1, name: '404' });
    expect(apiCalls()).toEqual([]);
    cleanup();
    await page('/help/chapter-create', ['student']);
    await screen.findByRole('heading', { level: 1, name: '404' });
    expect(apiCalls()).toContain('/api/docs/guides/chapter-create');
    expect(screen.queryByText('Postup tvorby')).toBeNull();
  });

  it('the images of a role guide come with the token and show as blob: URLs, nothing from the public folder', async () => {
    await page('/help/chapter-edit', ['teacher']);
    const image = await screen.findByRole('img', { name: 'Editor kapitoly' });
    expect(image.getAttribute('src')).toMatch(/^blob:docs\//);
    expect(apiCalls()).toContain('/api/docs/images/chapter-edit-form.webp');
    expect(screen.getByText('Postup úprav')).toBeTruthy();
  });

  it('even a server that sent a teacher guide to a student would not get it shown (the page checks the roles too)', async () => {
    leak = true;
    await page('/help/chapter-create', ['student']);
    await screen.findByRole('heading', { level: 1, name: '404' });
    expect(screen.queryByText('Postup tvorby')).toBeNull();
  });

  it('when the role guides do not load, the public ones still show with a notice', async () => {
    listFails = true;
    await page('/help', ['teacher']);
    await screen.findByText(t('roleFailed'));
    expect(cards()).toEqual(['Jak najít kapitolu', 'Zobrazit model']);
  });
});
