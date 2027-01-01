// @vitest-environment jsdom
// zlesak/mish#409: the model picker of the chapter editor searches listModels `name` (apps/api queryText(200)); a
// longer text is cut at a whole word before it is sent, without a notice (a picker's search shows what it found).
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n } from '../render';
import { ModelPicker } from '../../src/common/ModelPicker';

const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if ((url.searchParams.get('name') ?? '').length > 200)
    return new Response(JSON.stringify({ status: 400, code: 'REQUEST_INVALID', title: 'Bad Request' }), {
      status: 400,
    });
  return new Response(JSON.stringify({ total: 1, page: 0, elements: [{ id: 'm1', name: 'Femur' }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});
const sent = () =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === '/api/models');

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/select-dialog');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('#409 ModelPicker', () => {
  it('a pasted text over 200 asks for its whole words up to 200; the box keeps all of it', async () => {
    const user = userEvent.setup();
    const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker target={{ subchapterTitle: null }} onSelect={() => undefined} onClose={() => undefined} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const box = await screen.findByRole<HTMLInputElement>('searchbox', {
      name: i18n.t('chapters:editor.picker.search'),
    });
    await user.click(box);
    await user.paste(`${twentyWords} xy`);
    await waitFor(() => expect(sent().at(-1)?.searchParams.get('name')).toBe(twentyWords));
    expect(sent().every((u) => (u.searchParams.get('name') ?? '').length <= 200)).toBe(true);
    expect(box.value).toBe(`${twentyWords} xy`);
  });
});

describe('#719 ModelPicker', () => {
  it('says which part of the models is shown and keeps the chosen one outside it', async () => {
    const models = Array.from({ length: 50 }, (_, i) => ({ id: `m${i + 1}`, name: `Model ${i + 1}` }));
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/models/batch'
        ? json([{ id: 'm60', name: 'Model 60' }])
        : json({ total: 65, page: 0, elements: models }),
    );
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker
            target={{ subchapterTitle: null, selectedId: 'm60' }}
            onSelect={onSelect}
            onClose={() => undefined}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const chosen = await screen.findByRole('button', { name: 'Model 60' });
    expect(chosen.getAttribute('aria-pressed')).toBe('true');
    const note = screen.getByText(i18n.t('common:partial.models', { shown: 51, total: 65 }));
    expect(note.closest('[role="status"]')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: i18n.t('chapters:editor.picker.confirm') }));
    expect(onSelect).toHaveBeenCalledWith({ id: 'm60', name: 'Model 60' });
  });
});

describe('ModelPicker without a part to tell of', () => {
  const show = (selectedId?: string) =>
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker
            target={{ subchapterTitle: null, ...(selectedId ? { selectedId } : {}) }}
            onSelect={() => undefined}
            onClose={() => undefined}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('has no note when the chosen model added on top makes all of them shown', async () => {
    const models = Array.from({ length: 50 }, (_, i) => ({ id: `m${i + 1}`, name: `Model ${i + 1}` }));
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/models/batch'
        ? json([{ id: 'm51', name: 'Model 51' }])
        : json({ total: 51, page: 0, elements: models }),
    );
    show('m51');
    await screen.findByRole('button', { name: 'Model 51' });
    expect(screen.queryByText(i18n.t('common:partial.models', { shown: 50, total: 51 }))).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(i18n.t('chapters:editor.picker.count', { count: 51 }));
  });

  it('#724: says it is loading, then that the models failed, not that there are none', async () => {
    let answer: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    fetchSpy.mockImplementation(async () => {
      await gate;
      return json({ status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
    });
    show();
    const status = await screen.findByRole('status');
    expect(status.textContent).toBe(i18n.t('chapters:editor.picker.loading'));
    expect(screen.queryByText(i18n.t('chapters:editor.picker.empty.title'))).toBeNull();
    answer();
    await waitFor(() => expect(status.textContent).toBe(i18n.t('chapters:editor.picker.error')));
    expect(screen.queryByText(i18n.t('chapters:editor.picker.empty.title'))).toBeNull();
  });
});

describe('#994 a search and a draft chosen before', () => {
  const show = (selectedId?: string) =>
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker
            target={{ subchapterTitle: null, ...(selectedId ? { selectedId } : {}) }}
            onSelect={() => undefined}
            onClose={() => undefined}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('a search without a hit says that nothing matches it, not that there is no model', async () => {
    const user = userEvent.setup();
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').searchParams.get('name')
        ? json({ total: 0, page: 0, elements: [] })
        : json({ total: 1, page: 0, elements: [{ id: 'm1', name: 'Femur' }] }),
    );
    show();
    await user.type(await screen.findByRole('searchbox'), 'xyz');
    await screen.findByText(i18n.t('chapters:editor.picker.noMatch.title'));
    expect(screen.queryByText(i18n.t('chapters:editor.picker.empty.title'))).toBeNull();
  });

  it('a draft chosen before is not offered, only said', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/models/batch'
        ? json([{ id: 'm9', name: 'Lebka', state: 'draft' }])
        : json({ total: 1, page: 0, elements: [{ id: 'm1', name: 'Femur', state: 'published' }] }),
    );
    show('m9');
    await screen.findByText(new RegExp(i18n.t('chapters:editor.picker.draftChosen', { name: 'Lebka' })));
    expect(screen.queryByRole('button', { name: 'Lebka' })).toBeNull();
    const confirm = screen.getByRole('button', { name: i18n.t('chapters:editor.picker.confirm') });
    expect(confirm.hasAttribute('disabled') || confirm.getAttribute('aria-disabled') === 'true').toBe(true);
  });
});

describe('#994 the models offered', () => {
  it('each stands with who uploaded it and when', async () => {
    fetchSpy.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            total: 1,
            page: 0,
            elements: [{ id: 'm1', name: 'Femur', creatorName: 'Alice', created: '2026-12-12T10:00:00Z' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker target={{ subchapterTitle: null }} onSelect={() => undefined} onClose={() => undefined} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const item = await screen.findByRole('button', { name: 'Femur' });
    const described = document.getElementById(item.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(described).toContain('Alice');
    expect(described).toContain('2026');
  });
});

describe('CH-075 the teacher’s own drafts for a chapter not published', () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const show = (ownDrafts: boolean) =>
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelPicker
            target={{ subchapterTitle: null }}
            ownDraftsOf={ownDrafts ? 'alice-sub' : undefined}
            onSelect={onSelect}
            onClose={() => undefined}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  const onSelect = vi.fn();
  const serve = (drafts: unknown[], published: unknown[]) =>
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const elements = new URL(String(input), 'https://app').searchParams.get('state') === 'draft' ? drafts : published;
      return json({ total: elements.length, page: 0, elements });
    });
  const draftRequests = () => sent().filter((u) => u.searchParams.get('state') === 'draft');

  it('offers them first, marked as drafts, and asks only for the own ones', async () => {
    serve([{ id: 'd1', name: 'Lebka', state: 'draft' }], [{ id: 'm1', name: 'Femur', state: 'published' }]);
    const user = userEvent.setup();
    show(true);
    const draft = await screen.findByRole('button', { name: /^Lebka/ });
    expect(draft.textContent).toContain(i18n.t('chapters:list.state.draft'));
    const femur = await screen.findByRole('button', { name: /^Femur/ });
    expect(draft.compareDocumentPosition(femur) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(draftRequests().map((u) => u.searchParams.get('ownerId'))).toEqual(['alice-sub']);
    expect(screen.queryByText(i18n.t('chapters:editor.picker.hint'))).toBeNull();
    await user.click(draft);
    await user.click(screen.getByRole('button', { name: i18n.t('chapters:editor.picker.confirm') }));
    expect(onSelect).toHaveBeenCalledWith({ id: 'd1', name: 'Lebka' });
  });

  it('with no model at all says so and offers the upload, without speaking of published ones', async () => {
    serve([], []);
    show(true);
    await screen.findByRole('link', { name: i18n.t('chapters:editor.picker.empty.upload') });
    expect(screen.queryByText(i18n.t('chapters:editor.picker.empty.title'))).toBeNull();
    expect(screen.queryByText(i18n.t('chapters:editor.picker.empty.text'))).toBeNull();
  });

  it('a published chapter is offered published models only', async () => {
    serve([{ id: 'd1', name: 'Lebka', state: 'draft' }], [{ id: 'm1', name: 'Femur', state: 'published' }]);
    show(false);
    await screen.findByRole('button', { name: /^Femur/ });
    expect(screen.queryByRole('button', { name: /^Lebka/ })).toBeNull();
    expect(draftRequests()).toEqual([]);
  });
});
