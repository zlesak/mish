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
