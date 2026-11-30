// @vitest-environment jsdom
// The documentation pages (#60, M2-13): overview with search, area filter and cards by role; a guide with numbered
// steps and figures; what a student does not get (DOC). The manifest and guides are served from memory.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import DocsRoutes from './DocsRoutes';
import type { DocsEntry, DocsGuide } from './guide';

let roles: string[] = ['student'];
vi.mock('@mish/auth', () => ({ useAuth: () => ({ user: { id: 'u', name: 'U', roles } }) }));
vi.mock('../layout/ShellPage', () => ({
  ShellPage: ({ title, children }: { title: string; children: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock('../errors/NotFoundPage', () => ({ NotFoundPage: () => <h1>404</h1> }));

const entry = (id: string, title: string, over: Partial<DocsEntry> = {}): DocsEntry => ({
  id,
  title,
  area: 'chapter',
  roles: ['student', 'teacher', 'admin'],
  summary: `Popis ${title}`,
  status: 'ready',
  ...over,
});
const manifest: DocsEntry[] = [
  entry('chapter-find', 'Jak najít kapitolu'),
  entry('model-view', 'Zobrazit model', { area: 'model' }),
  entry('chapter-create', 'Vytvořit kapitolu', { roles: ['teacher', 'admin'] }),
  entry('model-edit', 'Upravit model', { area: 'model', roles: ['teacher'], status: 'planned' }),
];
const guides: Record<string, DocsGuide> = {
  'chapter-find': {
    id: 'chapter-find',
    title: 'Jak najít kapitolu',
    area: 'chapter',
    roles: ['student', 'teacher', 'admin'],
    blocks: [
      {
        id: 'a',
        type: 'list',
        data: { style: 'ordered', meta: { start: 2 }, items: [{ content: 'Krok <b>dva</b>', items: [] }] },
      },
      { id: 'b', type: 'image', data: { file: { url: '/docs/img/x.webp' }, alt: 'Seznam kapitol', caption: 'Výpis' } },
    ],
  },
  'chapter-create': {
    id: 'chapter-create',
    title: 'Vytvořit kapitolu',
    area: 'chapter',
    roles: ['teacher', 'admin'],
    blocks: [{ id: 'a', type: 'paragraph', data: { text: 'Postup tvorby' } }],
  },
};

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['docs'] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = url === '/docs/index.json' ? manifest : guides[url.replace(/^\/docs\/|\.json$/g, '')];
      return body ? new Response(JSON.stringify(body)) : new Response('', { status: 404 });
    }),
  );
});
afterEach(cleanup);

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'docs', ...options });

// DocsRoutes is imported statically: its code (renderer, text field) loads while the file is collected, not inside the
// first test's 5 s.
async function page(path: string, as: string[] = ['student']) {
  roles = as;
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/dokumentace" element={<DocsRoutes />} />
          <Route path="/dokumentace/:guideId" element={<DocsRoutes />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

const cards = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('overview', () => {
  it('a student sees the guides for everyone, not the teacher-only one and not a planned topic', async () => {
    await page('/dokumentace');
    await screen.findByText(t('count', { count: 2 }));
    expect(cards()).toEqual(['Jak najít kapitolu', 'Zobrazit model']);
    expect(screen.getAllByText(t('audience.all'))).toHaveLength(2);
  });

  it('a teacher also sees the teacher guide, marked for teachers; a planned topic stays hidden', async () => {
    await page('/dokumentace', ['student', 'teacher']);
    await screen.findByText(t('count', { count: 3 }));
    expect(cards()).toContain('Vytvořit kapitolu');
    const card = screen.getByRole('heading', { level: 2, name: 'Vytvořit kapitolu' }).closest('li')!;
    expect(within(card).getByText(t('audience.teacher'))).toBeTruthy();
    expect(within(screen.getByRole('heading', { level: 2, name: 'Jak najít kapitolu' }).closest('li')!).getByText(t('audience.all'))).toBeTruthy();
    expect(cards()).not.toContain('Upravit model');
  });

  it('search narrows the cards (diacritics and case ignored) and says when nothing matches', async () => {
    await page('/dokumentace');
    const search = await screen.findByRole('searchbox', { name: t('search.label') });
    fireEvent.change(search, { target: { value: 'NAJIT' } });
    await waitFor(() => expect(cards()).toEqual(['Jak najít kapitolu']));
    expect(screen.getByText(t('count', { count: 1 }))).toBeTruthy();
    fireEvent.change(search, { target: { value: 'xyz' } });
    await screen.findByRole('heading', { level: 2, name: t('noMatch.title') });
  });

  it('the area filter is a group of toggle buttons: pressing "Modely" leaves the model guide', async () => {
    await page('/dokumentace');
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

describe('guide', () => {
  it('renders numbered steps from the given number, a figure with alt and caption and the next guide', async () => {
    const { container } = await page('/dokumentace/chapter-find');
    await screen.findByRole('heading', { level: 1, name: 'Jak najít kapitolu' });
    expect(container.querySelector('ol')?.getAttribute('start')).toBe('2');
    expect(screen.getByRole('img', { name: 'Seznam kapitol' }).getAttribute('src')).toBe('/docs/img/x.webp');
    expect(screen.getByText('Výpis').tagName).toBe('FIGCAPTION');
    expect(screen.getByRole('link', { name: /Zobrazit model/ }).getAttribute('href')).toBe('/dokumentace/model-view');
    expect(screen.getByText(t('nav.next'))).toBeTruthy();
  });

  it('a student asking for a teacher-only guide gets the 404 page (DOC-007), as for an unknown or unwritten one', async () => {
    for (const id of ['chapter-create', 'nope', 'model-edit', '..%2Fx']) {
      await page(`/dokumentace/${id}`);
      await screen.findByRole('heading', { level: 1, name: '404' });
      cleanup();
    }
  });

  it('the teacher gets the teacher-only guide', async () => {
    await page('/dokumentace/chapter-create', ['student', 'teacher']);
    await screen.findByRole('heading', { level: 1, name: 'Vytvořit kapitolu' });
    expect(screen.getByText('Postup tvorby')).toBeTruthy();
  });
});
