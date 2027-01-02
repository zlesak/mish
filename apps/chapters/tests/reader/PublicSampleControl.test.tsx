// @vitest-environment jsdom
// CH-077: the admin marks the public sample only after a dialog that says what becomes public, warns about missing
// authors and licences and asks to confirm the rights; a teacher only reads that the chapter is the sample.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter } from '@mish/api-client/chapters';
import { I18nextProvider, type I18n } from '@mish/i18n';
import PublicSampleControl from '../../src/reader/PublicSampleControl';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  state: 'published',
  version: 4,
  modelIds: ['m1'],
  content: { blocks: [{ id: 'i1', type: 'image', data: { alt: 'Řez kostí' } }] },
} as unknown as Chapter;

let state: { sample: boolean; current: { chapterId: string; name: string } | null };
let written: { method: string; body: unknown }[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (url.pathname.endsWith('/public-sample') && method === 'GET') return json(state);
  if (url.pathname === '/api/models/by-ids' || url.searchParams.has('ids')) return json([{ id: 'm1', name: 'Femur' }]);
  written.push({ method, body: init?.body ? JSON.parse(String(init.body)) : null });
  return json({ sample: true, current: { chapterId: 'c1', name: 'Stehenní kost' } });
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['admin'])).restore();
  i18n = await loadI18n();
  await import('@mish/ui/dialog');
});
beforeEach(() => {
  state = { sample: false, current: { chapterId: 'c0', name: 'Pánev' } };
  written = [];
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, { ns: 'chapters', ...values }) as string;
const show = (isAdmin: boolean) =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <PublicSampleControl chapter={chapter} isAdmin={isAdmin} />
      </QueryClientProvider>
    </I18nextProvider>,
  );

describe('the mark of the public sample', () => {
  it('says what becomes public and marks only after the confirmation of the rights', async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(await screen.findByRole('button', { name: t('publicSample.set.button') }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(dialog.textContent).toContain('Femur'));
    expect(dialog.textContent).toContain(t('publicSample.set.replaces', { name: 'Pánev' }));
    expect(dialog.textContent).toContain(t('publicSample.uncredited.model', { name: 'Femur' }));
    expect(dialog.textContent).toContain(t('publicSample.uncredited.picture', { name: 'Řez kostí' }));
    const confirm = screen.getByRole('button', { name: t('publicSample.set.confirm') });
    await user.click(confirm);
    expect(written).toEqual([]);
    await user.click(screen.getByRole('checkbox', { name: t('publicSample.set.rights') }));
    await user.click(confirm);
    await waitFor(() => expect(written).toEqual([{ method: 'PUT', body: { version: 4, rightsConfirmed: true } }]));
  });

  it('a teacher reads that the chapter is the sample and has no button', async () => {
    state = { sample: true, current: { chapterId: 'c1', name: 'Stehenní kost' } };
    show(false);
    await screen.findByText(t('publicSample.is.text'));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
