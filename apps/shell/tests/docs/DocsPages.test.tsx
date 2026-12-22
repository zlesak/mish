// @vitest-environment jsdom
// The documentation pages (#60, M2-13): overview with search, area filter and cards by role; a guide with numbered
// steps and figures; what a student does not get (DOC). The manifest and guides are served from memory.
// #531: an image of a role guide that does not load, the life of the `blob:` URLs, and what an earlier answer may show.
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { areaLabel } from '../../src/docs/DocsOverviewPage';
import DocsRoutes from '../../src/docs/DocsRoutes';
import { docsAreas, type DocsEntry, type DocsGuide } from '../../src/docs/guide';
import { createQueryClient } from '../../src/queryClient';

/** null = anonymous (no user, never calls the API). */
let roles: string[] | null = ['student'];
let userId = 'u';
vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  useAuth: () => ({ user: roles ? { id: userId, name: 'U', roles } : undefined }),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock('../../src/layout/ShellPage', () => ({
  ShellPage: ({ title, children }: { title: string; children: ReactNode }) => (
    <main id="main-content" tabIndex={-1}>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock('../../src/errors/NotFoundPage', () => ({
  NotFoundPage: () => (
    <main id="main-content" tabIndex={-1}>
      <h1>404</h1>
    </main>
  ),
}));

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
      {
        id: 'c',
        type: 'image',
        data: { file: { url: '/api/docs/images/chapter-edit-save.webp' }, alt: 'Uložení <změn>', caption: 'Uložit' },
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
/** Every request is rejected, as in a browser without a network. */
let offline = false;
/** Statuses answered instead of the static manifest or a static guide. */
let staticFails: Record<string, 404 | 503> = {};
/** A broken server that ignores the roles (the page must still not show a guide of another role). */
let leak = false;
/** Images that do not load: the request fails, the server refuses it, or it never answers (until aborted). */
let broken: Record<string, 'rejects' | 'refused' | 'hangs'> = {};
/** The status the API answers a guide request with instead of the guide. */
let guideFails: 401 | 404 | 503 | null = null;
let listExpired = false;
/** Requests matching this wait until `release()`. */
let held: RegExp | null = null;
let waiting: (() => void)[] = [];
const release = () => {
  held = null;
  waiting.splice(0).forEach((resume) => resume());
};
const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (held?.test(url)) await new Promise<void>((resume) => waiting.push(resume));
  if (offline) throw new TypeError('Failed to fetch');
  if (staticFails[url]) return new Response('', { status: staticFails[url] });
  if (url.startsWith('/api/')) {
    if (roles === null) return problem(401);
    if (url === '/api/docs/guides' && listExpired) return problem(401);
    if (url === '/api/docs/guides')
      return listFails ? problem(503) : Response.json(leak ? roleManifest : roleManifest.filter(readable));
    const guide = /^\/api\/docs\/guides\/(.+)$/.exec(url)?.[1];
    if (guide !== undefined) {
      if (guideFails !== null) return problem(guideFails);
      const g = roleGuides[guide];
      return g && (leak || readable(g)) ? Response.json(g) : problem(404);
    }
    const image = /^\/api\/docs\/images\/(.+)$/.exec(url)?.[1];
    const how = broken[image!];
    if (how === 'rejects') throw new TypeError('network');
    if (how === 'refused') return problem(403);
    if (how === 'hangs')
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      );
    const owner = Object.values(roleGuides).find((g) => JSON.stringify(g.blocks).includes(`/api/docs/images/${image}`));
    return owner && readable(owner) ? new Response(new Blob(['webp'], { type: 'image/webp' })) : problem(404);
  }
  const body = url === '/docs/index.json' ? manifest : guides[url.replace(/^\/docs\/|\.json$/g, '')];
  return body ? new Response(JSON.stringify(body)) : new Response('', { status: 404 });
});
const apiCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/'));

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['docs', 'shell'] });
  vi.stubGlobal('fetch', fetchMock);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:docs/${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  fetchMock.mockClear();
  listFails = false;
  listExpired = false;
  offline = false;
  staticFails = {};
  leak = false;
  broken = {};
  guideFails = null;
  held = null;
  waiting = [];
  userId = 'u';
  onlineManager.setOnline(true);
  vi.mocked(URL.createObjectURL).mockClear();
  vi.mocked(URL.revokeObjectURL).mockClear();
});

const created = () => vi.mocked(URL.createObjectURL).mock.results.map((r) => r.value as string);
const revoked = () => vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url);

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'docs', ...options });

// DocsRoutes is imported statically: its code (renderer, text field) loads while the file is collected, not inside the
// first test's 5 s.
async function page(path: string, as: string[] | null = ['student'], client: QueryClient = createQueryClient()) {
  roles = as;
  const tree = () => (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/help" element={<DocsRoutes />} />
            <Route path="/help/:guideId" element={<DocsRoutes />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  /** Renders again, so that a change of the signed-in user is seen. */
  return { ...view, again: () => view.rerender(tree()) };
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

describe('images of a role guide (#531)', () => {
  it.each(['rejects', 'refused'] as const)(
    'a request that %s leaves out only that image; its alternative text and caption are shown instead',
    async (how) => {
      broken = { 'chapter-edit-save.webp': how };
      await page('/help/chapter-edit', ['teacher']);
      const image = await screen.findByRole('img', { name: 'Editor kapitoly' });
      expect(image.getAttribute('src')).toMatch(/^blob:docs\//);
      expect(screen.getByText('Postup úprav')).toBeTruthy();
      expect(screen.getByText('Obrázek se nepodařilo načíst: Uložení <změn>')).toBeTruthy();
      expect(screen.getByText('Uložit').tagName).toBe('FIGCAPTION');
      expect(screen.getAllByRole('img')).toHaveLength(1);
    },
  );

  it('leaving while an image is still loading leaves no blob: URL behind', async () => {
    broken = { 'chapter-edit-save.webp': 'hangs' };
    const view = await page('/help/chapter-edit', ['teacher']);
    await waitFor(() => expect(apiCalls()).toContain('/api/docs/images/chapter-edit-save.webp'));
    // The other image has arrived by now.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    view.unmount();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(revoked()).toEqual(created());
  });

  it('shown URLs are alive; another guide and leaving revoke them; a return makes new ones', async () => {
    const client = createQueryClient();
    const view = await page('/help/chapter-edit', ['teacher'], client);
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    const shown = screen.getAllByRole('img').map((img) => img.getAttribute('src'));
    expect(shown).toHaveLength(2);
    expect(revoked().filter((url) => shown.includes(url))).toEqual([]);
    fireEvent.click(screen.getAllByRole('link', { name: /Vytvořit kapitolu/ })[0]!);
    await screen.findByRole('heading', { level: 1, name: 'Vytvořit kapitolu' });
    expect(revoked()).toEqual(created());
    fireEvent.click(screen.getAllByRole('link', { name: /Upravit kapitolu/ })[0]!);
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    const again = screen.getAllByRole('img').map((img) => img.getAttribute('src'));
    expect(again.filter((url) => shown.includes(url))).toEqual([]);
    expect(revoked().filter((url) => again.includes(url))).toEqual([]);
    view.unmount();
    expect(revoked()).toEqual(created());
  });
});

/** Lets the requests that are not held answer and the page follow. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const loading = () => screen.queryByText(t('loading'));
const imageSources = () => screen.queryAllByRole('img').map((img) => img.getAttribute('src'));

describe('answers of an earlier visit (#531)', () => {
  it.each([404, 503] as const)(
    'a %s wins over the cached guide; on the next visit it is not shown while the guide is asked again',
    async (status) => {
      const client = createQueryClient();
      const visit = () => page('/help/chapter-edit', ['teacher'], client);
      const problemShown = () =>
        status === 404 ? screen.queryByRole('heading', { name: '404' }) : screen.queryByRole('alert');
      let view = await visit();
      await screen.findByText('Postup úprav');
      view.unmount();

      guideFails = status;
      view = await visit();
      await waitFor(() => expect(problemShown()).toBeTruthy());
      expect(screen.queryByText('Postup úprav')).toBeNull();
      view.unmount();

      guideFails = null;
      held = /guides\/chapter-edit$/;
      await visit();
      await settle();
      expect(loading()).toBeTruthy();
      expect(problemShown()).toBeNull();
      release();
      await screen.findByText('Postup úprav');
    },
  );

  it('the failed notice of the list is not shown while the list is asked again', async () => {
    const client = createQueryClient();
    listFails = true;
    const view = await page('/help', ['teacher'], client);
    await screen.findByText(t('roleFailed'));
    view.unmount();

    listFails = false;
    held = /\/api\/docs\/guides$/;
    await page('/help', ['teacher'], client);
    await settle();
    expect(loading()).toBeTruthy();
    expect(screen.queryByText(t('roleFailed'))).toBeNull();
    release();
    await screen.findByText(t('count', { count: 4 }));
  });

  it.each([
    ['another user', () => (userId = 'v')],
    ['other roles', () => (roles = ['teacher', 'admin'])],
  ])('%s: neither the list nor an open guide is taken from the earlier answer', async (_, change) => {
    for (const [path, request, earlier] of [
      ['/help', /\/api\/docs\/guides$/, 'Upravit kapitolu'],
      ['/help/chapter-edit', /guides\/chapter-edit$/, 'Postup úprav'],
    ] as const) {
      userId = 'u';
      const view = await page(path, ['teacher']);
      await screen.findByText(earlier);
      held = request;
      change();
      view.again();
      await settle();
      expect(loading()).toBeTruthy();
      expect(screen.queryByText(earlier)).toBeNull();
      release();
      await screen.findByText(earlier);
      view.unmount();
    }
  });

  it('another user whose guide is already cached gets their own files, never the ones on screen', async () => {
    const client = createQueryClient();
    const visit = () => page('/help/chapter-edit', ['teacher'], client);
    userId = 'v';
    let view = await visit();
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    view.unmount();
    await settle();

    userId = 'u';
    view = await visit();
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    const others = imageSources();
    held = /images/;
    fetchMock.mockClear();
    userId = 'v';
    view.again();
    await settle();
    expect(loading()).toBeTruthy();
    expect(imageSources()).toEqual([]);
    release();
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    expect(imageSources().filter((src) => others.includes(src))).toEqual([]);
    expect(apiCalls().filter((url) => url.includes('/images/'))).toHaveLength(2);
  });

  it('images are not kept after leaving: a return waits for them', async () => {
    const client = createQueryClient();
    const view = await page('/help/chapter-edit', ['teacher'], client);
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    view.unmount();
    await settle();
    held = /images/;
    await page('/help/chapter-edit', ['teacher'], client);
    await settle();
    expect(loading()).toBeTruthy();
    expect(imageSources()).toEqual([]);
    release();
    await screen.findByRole('img', { name: 'Editor kapitoly' });
  });

  it('back on a guide already seen, nothing is drawn with the URLs of before while its images load', async () => {
    await page('/help/chapter-edit', ['teacher']);
    await screen.findByRole('img', { name: 'Editor kapitoly' });
    fireEvent.click(screen.getAllByRole('link', { name: /Vytvořit kapitolu/ })[0]!);
    await screen.findByText('Postup tvorby');
    held = /images/;
    fireEvent.click(screen.getAllByRole('link', { name: /Upravit kapitolu/ })[0]!);
    await settle();
    expect(loading()).toBeTruthy();
    expect(screen.queryByText(/Obrázek se nepodařilo načíst/)).toBeNull();
    expect(imageSources()).toEqual([]);
    release();
    await screen.findByRole('img', { name: 'Editor kapitoly' });
  });

  it('offline: the notice comes at once, the query does not wait for the network', async () => {
    onlineManager.setOnline(false);
    listFails = true;
    await page('/help', ['teacher']);
    await screen.findByText(t('roleFailed'));
  });
});

const retryName = () => i18n.t('error.retry', { ns: 'shell' });
const retryButton = () => screen.getByRole('button', { name: retryName() });
const notFoundShown = () => screen.queryByRole('heading', { name: '404' });
const loadError = async () => {
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText(t('guideFailed'))).toBeTruthy();
  expect(notFoundShown()).toBeNull();
  return alert;
};
/** Presses the retry with the keyboard on it, as `useRetryFocus` needs. */
const retry = () => {
  retryButton().focus();
  fireEvent.click(retryButton());
};

describe('a guide that could not be loaded (#576)', () => {
  const failures = {
    offline: [() => (offline = true), () => (offline = false)],
    'a 503 of the list': [() => (listFails = true), () => (listFails = false)],
    'a 503 of the guide': [() => (guideFails = 503), () => (guideFails = null)],
    'a 503 of the manifest': [() => (staticFails = { '/docs/index.json': 503 }), () => (staticFails = {})],
    'a 404 of the manifest': [() => (staticFails = { '/docs/index.json': 404 }), () => (staticFails = {})],
    'a 401 of the list': [() => (listExpired = true), () => (listExpired = false)],
    'a 401 of the guide': [() => (guideFails = 401), () => (guideFails = null)],
  } as const;

  it.each(Object.keys(failures) as (keyof typeof failures)[])(
    '%s shows the load error, not the 404 page; the retry shows the guide',
    async (name) => {
      const [fail, mend] = failures[name];
      fail();
      await page('/help/chapter-edit', ['teacher']);
      await loadError();
      mend();
      held = /./;
      retry();
      await settle();
      expect(loading()).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(notFoundShown()).toBeNull();
      release();
      await screen.findByText('Postup úprav');
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it.each(Object.keys(failures) as (keyof typeof failures)[])(
    '%s: a retry that fails again shows the error again, with the keyboard on the new button',
    async (name) => {
      failures[name][0]();
      await page('/help/chapter-edit', ['teacher']);
      await loadError();
      const before = fetchMock.mock.calls.length;
      retry();
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
      await loadError();
      await waitFor(() => expect(document.activeElement).toBe(retryButton()));
    },
  );

  it('while the guide is being loaded, neither the 404 page nor the error flashes', async () => {
    held = /./;
    await page('/help/chapter-edit', ['teacher']);
    for (const next of [/guides/, /images/, /images/]) {
      await settle();
      expect(loading()).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(notFoundShown()).toBeNull();
      held = next;
      waiting.splice(0).forEach((resume) => resume());
    }
    release();
    await screen.findByText('Postup úprav');
  });

  it.each(['a 503 of the list', 'a 503 of the guide'] as const)(
    '%s: after a retry that succeeded the keyboard is on the page, not lost',
    async (name) => {
      failures[name][0]();
      await page('/help/chapter-edit', ['teacher']);
      await loadError();
      failures[name][1]();
      retry();
      await screen.findByText('Postup úprav');
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
    },
  );

  it('a failed list and manifest are both asked again by one retry', async () => {
    listFails = true;
    staticFails = { '/docs/index.json': 503 };
    await page('/help/chapter-edit', ['teacher']);
    await loadError();
    listFails = false;
    staticFails = {};
    retry();
    await screen.findByText('Postup úprav');
  });

  it('a public guide whose file is missing is the 404 page', async () => {
    staticFails = { '/docs/chapter-find.json': 404 };
    await page('/help/chapter-find');
    await screen.findByRole('heading', { name: '404' });
  });

  it('a guide loaded earlier is not shown when the list fails now', async () => {
    const client = createQueryClient();
    const view = await page('/help/chapter-edit', ['teacher'], client);
    await screen.findByText('Postup úprav');
    view.unmount();
    await client.invalidateQueries();
    listFails = true;
    await page('/help/chapter-edit', ['teacher'], client);
    await loadError();
    expect(screen.queryByText('Postup úprav')).toBeNull();
  });

  it('a public guide is shown when only the role list fails, and offers a retry when its own file fails', async () => {
    listFails = true;
    const view = await page('/help/chapter-find', ['teacher']);
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
    view.unmount();
    staticFails = { '/docs/chapter-find.json': 503 };
    await page('/help/chapter-find', ['teacher']);
    await loadError();
    staticFails = {};
    retry();
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
  });

  it('offline, an anonymous visitor gets the load error and the retry never calls the API', async () => {
    offline = true;
    await page('/help/chapter-find', null);
    await loadError();
    offline = false;
    retry();
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
    expect(apiCalls()).toEqual([]);
  });

  it.each(['chapter-create', 'nope'])(
    'the error on a guide the user may not read (%s) says nothing about it; a retry ends on the 404 page',
    async (id) => {
      listFails = true;
      await page(`/help/${id}`, ['student']);
      const alert = await loadError();
      expect(alert.textContent).toBe(`${t('guideFailed')}${retryName()}`);
      expect(apiCalls()).toEqual(['/api/docs/guides']);
      listFails = false;
      retry();
      await screen.findByRole('heading', { name: '404' });
    },
  );

  it('a guide the list does not give stays a 404 page when its request fails', async () => {
    guideFails = 503;
    await page('/help/chapter-create', ['student']);
    await screen.findByRole('heading', { name: '404' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a listed guide the server answers 404 for is the 404 page', async () => {
    guideFails = 404;
    await page('/help/chapter-edit', ['teacher']);
    await screen.findByRole('heading', { name: '404' });
  });

  it('after a change of user, the error of the earlier one is gone and their answers are asked again', async () => {
    listFails = true;
    const view = await page('/help/chapter-edit', ['teacher']);
    await loadError();
    listFails = false;
    held = /api/;
    userId = 'v';
    view.again();
    await settle();
    expect(loading()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    release();
    await screen.findByText('Postup úprav');
  });

  it.each(['a 503 of the list', 'a 503 of the guide'] as const)(
    '%s: a retry that ends on the 404 page leaves the keyboard on that page',
    async (name) => {
      failures[name][0]();
      // A guide that is gone by the time of the retry.
      await page('/help/chapter-edit', ['teacher']);
      await loadError();
      failures[name][1]();
      guideFails = 404;
      retry();
      await screen.findByRole('heading', { name: '404' });
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
    },
  );

  const revisits = [
    ['/help/chapter-find', '/docs/index.json', 'Krok'],
    ['/help/chapter-find', '/docs/chapter-find.json', 'Krok'],
    ['/help', '/docs/index.json', 'Zobrazit model'],
  ] as const;
  it.each(revisits)('a return to %s when %s fails now never shows the old page', async (path, file, text) => {
    const client = createQueryClient();
    const view = await page(path, ['student'], client);
    await screen.findAllByText(text, { exact: false });
    view.unmount();
    await settle();
    staticFails = { [file]: 503 };
    held = /\.json/;
    await page(path, ['student'], client);
    await settle();
    expect(loading()).toBeTruthy();
    expect(screen.queryAllByText(text, { exact: false })).toEqual([]);
    release();
    await screen.findByRole('alert');
  });

  it('from the overview to a guide the manifest is not asked again, so nothing shown is taken away', async () => {
    await page('/help');
    const link = await screen.findByRole('link', { name: 'Jak najít kapitolu' });
    staticFails = { '/docs/index.json': 503 };
    fireEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/docs/index.json')).toHaveLength(1);
  });
});
