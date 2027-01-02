// @vitest-environment jsdom
// The search on `/help` (#1060, DOC-009): texts asked only when somebody searches, only of the guides the reader may
// read, title search working without them, and a hit that opens the guide at its section.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import DocsRoutes from '../../src/docs/DocsRoutes';
import type { DocsEntry, DocsGuide } from '../../src/docs/guide';
import { createQueryClient } from '../../src/queryClient';

let roles: string[] | null = null;
vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  useAuth: () => ({ user: roles ? { id: 'u', name: 'U', roles } : undefined }),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock('../../src/layout/ShellPage', () => ({
  ShellPage: ({ title, children }: { title: string; children?: ReactNode }) => (
    <main id="main-content" tabIndex={-1}>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

const entry = (id: string, title: string, forRoles: string[] = []): DocsEntry => ({
  id,
  title,
  area: 'chapter',
  roles: forRoles,
  summary: `Popis: ${title}`,
  status: 'ready',
});
const guide = (e: DocsEntry, text: string): DocsGuide => ({
  id: e.id,
  title: e.title,
  area: e.area,
  roles: e.roles,
  blocks: [
    { id: 'h', type: 'header', data: { text: 'Oddíl jedna', level: 2 } },
    { id: 'p', type: 'paragraph', data: { text } },
  ],
});
const open = entry('open', 'Veřejný návod');
const secret = entry('secret', 'Učitelský návod', ['teacher']);
const files: Record<string, unknown> = {
  '/docs/index.json': [open],
  '/docs/open.json': guide(open, 'Zápis kódem do skupiny.'),
  '/api/docs/guides': [secret],
  '/api/docs/guides/secret': guide(secret, 'Co učitel vidí o studentovi.'),
};
let failing: string | null = null;
let held = false;
let waiting: (() => void)[] = [];
const fetchMock = vi.fn(async (input: string | URL) => {
  const url = String(input);
  const text = url === '/docs/open.json' || url === '/api/docs/guides/secret';
  if (text && held) await new Promise<void>((resume) => waiting.push(resume));
  if (url === failing) return new Response('', { status: 503 });
  return Response.json(files[url]);
});
const asked = () => fetchMock.mock.calls.map(([url]) => String(url));

let i18n: I18n;
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'docs', ...options });
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['docs', 'shell'] });
  vi.stubGlobal('fetch', fetchMock);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  fetchMock.mockClear();
  failing = null;
  held = false;
  waiting = [];
});

function Where() {
  const { pathname, search, hash } = useLocation();
  const how = useNavigationType();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="where">{pathname + decodeURIComponent(search) + hash}</span>
      <span data-testid="how">{how}</span>
      <button type="button" onClick={() => void navigate(-1)}>
        back
      </button>
      <Link to="/help">again</Link>
    </>
  );
}
const where = () => screen.getByTestId('where').textContent;
const value = () => screen.getByRole<HTMLInputElement>('searchbox').value;

async function page(as: string[] | null, path = '/help') {
  roles = as;
  render(
    <QueryClientProvider client={createQueryClient()}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/help" element={<DocsRoutes />} />
            <Route path="/help/:guideId" element={<DocsRoutes />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return screen.findByRole('searchbox', { name: t('search.label') });
}
const type = (field: Element | null, value: string) => fireEvent.change(field!, { target: { value } });
const titles = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const said = (text: string) => waitFor(() => expect(screen.getAllByRole('status')[0]!.textContent).toBe(text));

describe('search in the text of the guides', () => {
  it('asks for the texts only when somebody searches, and once', async () => {
    const field = await page(['teacher']);
    await screen.findByText(t('count', { count: 2 }));
    expect(asked()).toEqual(['/docs/index.json', '/api/docs/guides']);
    type(field, 'stud');
    await screen.findByRole('link', { name: secret.title });
    expect(titles()).toEqual([secret.title]);
    type(field, 'studentovi');
    type(field, '');
    type(field, 'kód');
    await waitFor(() => expect(titles()).toEqual([open.title]));
    expect(asked().filter((url) => url.endsWith('open.json') || url.endsWith('/secret'))).toHaveLength(2);
  });

  it('a visitor and a student get neither the text of a teacher guide nor a request for it', async () => {
    for (const as of [null, ['student']]) {
      const field = await page(as);
      type(field, 'studentovi');
      await said(t('count', { count: 0 }));
      expect(screen.getByRole('heading', { level: 2, name: t('noMatch.title') })).toBeTruthy();
      expect(asked()).not.toContain('/api/docs/guides/secret');
      cleanup();
    }
  });

  it('searches titles while the texts are on the way and answers the newest query when they arrive', async () => {
    held = true;
    const field = await page(['teacher']);
    type(field, 'učitel');
    expect(titles()).toEqual([secret.title]);
    await said(t('searchingTexts'));
    type(field, 'zápis');
    expect(titles()).toEqual([]);
    expect(screen.queryByRole('heading', { level: 2, name: t('noMatch.title') })).toBeNull();
    await act(async () => waiting.splice(0).forEach((resume) => resume()));
    await said(t('count', { count: 1 }));
    expect(titles()).toEqual([open.title]);
  });

  it('a text that does not load leaves the search by title, and says so', async () => {
    failing = '/api/docs/guides/secret';
    const field = await page(['teacher']);
    type(field, 'učitelský');
    const note = await screen.findByText(t('textsFailed', { count: 1 }));
    expect(titles()).toEqual([secret.title]);
    const region = note.closest('[role="status"]')!;
    // A region of its own, there before the search and with the same words at every letter: said once.
    expect(region.textContent).toBe(t('textsFailed', { count: 1 }));
    type(field, 'učitelsk');
    expect(screen.getByText(t('textsFailed', { count: 1 }))).toBe(note);
    type(field, '');
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('');
  });

  it('says so when no guide has every word, and shows the closest', async () => {
    const field = await page(null);
    type(field, 'skupiny jednorožec');
    await said(t('partial', { count: 1 }));
    expect(titles()).toEqual([open.title]);
  });

  it('says the number only when the typing rests', async () => {
    const field = await page(null);
    type(field, 'zápis');
    await said(t('count', { count: 1 }));
    vi.useFakeTimers();
    try {
      const status = screen.getAllByRole('status')[0]!;
      for (const typed of ['nic', 'nick']) {
        type(field, typed);
        await act(() => vi.advanceTimersByTimeAsync(400));
      }
      // 800 ms of typing, never 500 without a letter: nothing new was said.
      expect(status.textContent).toBe(t('count', { count: 1 }));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(status.textContent).toBe(t('count', { count: 0 }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the search and the area in the address, in place of the entry, and Back from a hit returns to it', async () => {
    const field = await page(null);
    type(field, 'skupiny');
    await waitFor(() => expect(where()).toBe('/help?q=skupiny'));
    expect(screen.getByTestId('how').textContent).toBe('REPLACE');
    fireEvent.click(screen.getByRole('button', { name: t('area.chapter') }));
    await waitFor(() => expect(where()).toBe('/help?q=skupiny&area=chapter'));
    fireEvent.click(await screen.findByRole('link', { name: open.title }));
    await screen.findByRole('heading', { level: 1, name: open.title });
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await screen.findByRole('link', { name: open.title });
    expect(value()).toBe('skupiny');
    expect(screen.getByRole('button', { name: t('area.chapter') }).getAttribute('aria-pressed')).toBe('true');
    type(screen.getByRole('searchbox'), '');
    await waitFor(() => expect(where()).toBe('/help?area=chapter'));
    fireEvent.click(screen.getByRole('button', { name: t('area.all') }));
    await waitFor(() => expect(where()).toBe('/help'));
  });

  it('keeps the caret while typing in the middle of the query', async () => {
    const field = (await page(null, '/help?q=skupiny')) as HTMLInputElement;
    field.focus();
    field.setSelectionRange(3, 3);
    fireEvent.input(field, { target: { value: 'skuXpiny', selectionStart: 4, selectionEnd: 4 } });
    await waitFor(() => expect(where()).toBe('/help?q=skuXpiny'));
    expect(field.value).toBe('skuXpiny');
    expect(field.selectionStart).toBe(4);
  });

  it('takes the search from a shared address, cut when overlong, and empties it with a link to the page', async () => {
    await page(null, `/help?q=${'a'.repeat(5000)}&area=nonsense`);
    expect(value()).toHaveLength(200);
    expect(screen.getByRole('button', { name: t('area.all') }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('link', { name: 'again' }));
    await waitFor(() => expect(value()).toBe(''));
    type(screen.getByRole('searchbox'), 'b'.repeat(5000));
    expect(value()).toHaveLength(200);
  });

  it('a hit shows the section and a piece of text, and opens the guide at that section', async () => {
    const field = await page(null);
    type(field, 'skupiny');
    const link = await screen.findByRole('link', { name: open.title });
    await screen.findByText('Zápis kódem do skupiny.', { exact: false });
    expect(screen.getByText('Oddíl jedna')).toBeTruthy();
    expect(link.getAttribute('href')).toBe('/help/open#content-h');
    fireEvent.click(link);
    const heading = await screen.findByRole('heading', { level: 2, name: 'Oddíl jedna' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByTestId('where').textContent).toBe('/help/open#content-h');
  });
});
