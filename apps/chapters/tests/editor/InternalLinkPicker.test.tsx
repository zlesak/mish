// @vitest-environment jsdom
// #719: the link to a page of the application: a part of the list says how many there are.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n } from '../render';
import { InternalLinkPicker } from '../../src/editor/InternalLinkPicker';

const chapters = Array.from({ length: 20 }, (_, i) => ({ id: `c${i + 1}`, name: `Kapitola ${i + 1}` }));
let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ total: 304, page: 0, elements: chapters }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
});
afterEach(() => cleanup());

describe('#719 InternalLinkPicker', () => {
  it('says 20 of 304 in a status, not "20 results"', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <InternalLinkPicker value={null} chosenName={undefined} onChoose={() => undefined} showRequired={false} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const note = await screen.findByText(i18n.t('common:partial.chapters', { shown: 20, total: 304 }));
    expect(note.getAttribute('role')).toBe('status');
    expect(screen.queryByText(i18n.t('chapters:editor.link.app.count', { count: 20 }))).toBeNull();
  });

  it('CH-070: a chosen target that is a draft says the students will not see it', async () => {
    vi.mocked(fetch).mockImplementation(async (input) =>
      Response.json(
        String(input).includes('/summary') ? { id: 'c1', state: 'draft' } : { total: 20, page: 0, elements: chapters },
      ),
    );
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <InternalLinkPicker
            value={{ kind: 'chapter', id: 'c1' }}
            chosenName="Kapitola 1"
            onChoose={() => undefined}
            showRequired={false}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(await screen.findByText(i18n.t('chapters:editor.link.app.draft', { kind: 'chapter' }))).toBeTruthy();
  });

  it('CH-070: the edited chapter chosen as its own target says nothing about a draft', async () => {
    vi.mocked(fetch).mockImplementation(async (input) =>
      Response.json(
        String(input).includes('/summary') ? { id: 'c1', state: 'draft' } : { total: 20, page: 0, elements: chapters },
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/c1/edit']}>
            <Routes>
              <Route
                path=":chapterId/edit"
                element={
                  <InternalLinkPicker
                    value={{ kind: 'chapter', id: 'c1' }}
                    chosenName="Kapitola 1"
                    onChoose={() => undefined}
                    showRequired={false}
                  />
                }
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await waitFor(() => expect(client.getQueryData(['link-target', 'chapter', 'c1'])).toBeDefined());
    expect(screen.queryByText(i18n.t('chapters:editor.link.app.draft', { kind: 'chapter' }))).toBeNull();
  });
});
