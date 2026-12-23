// @vitest-environment jsdom
// #679: adding and removing an access without an answer: the page does not say it failed, the list is read again, and
// sending the same form again does not add a second access.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { Chapter } from '@mish/api-client/chapters';
import AccessPanel from '../../src/reader/AccessPanel';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const chapter: Chapter = { id: 'c1', name: 'Stehenní kost', version: 5, state: 'draft', ownerId: 'alice-sub' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const grant = {
  id: 'gr1',
  chapterId: 'c1',
  target: { type: 'all-authenticated' },
  origin: { type: 'direct' },
  active: true,
};

/** What a write meets: a refusal, a server that does not answer, no connection, an answer lost after the write. */
type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost';
let mode: Mode;
let grants: unknown[];
const keys: (string | null)[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (method === 'GET' && url.pathname === '/api/chapters/c1/access-grants') return json(grants);
  if (method === 'GET') return problem(404, 'NOT_FOUND');
  if (method === 'POST') keys.push(new Headers(init?.headers).get('Idempotency-Key'));
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  grants = method === 'POST' ? [grant] : [];
  if (mode === 'lost') throw new TypeError('Failed to fetch');
  return method === 'POST' ? json(grant, 201) : new Response(null, { status: 204 });
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/date-field'), import('@mish/access/form')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string) => i18n.t(`access:${key}`);
const problemText = (code: string) => i18n.t(`errors:${code}`);
const panel = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <MemoryRouter>
          <AccessPanel chapter={chapter} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
const goOffline = () => {
  mode = 'offline';
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
};

describe.each(['cs', 'en'])('#679: the access of a chapter, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    grants = [];
    keys.length = 0;
  });

  async function fill() {
    const user = userEvent.setup();
    panel();
    await screen.findByText(t('empty.text'), { exact: false });
    await user.click(screen.getByRole('button', { name: t('add.title') }));
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: t('add.kinds.all') }));
    const send = () => user.click(screen.getByRole('button', { name: t('add.submit') }));
    return { user, send };
  }

  it('adding: a refusal stays a refusal', async () => {
    const { send } = await fill();
    mode = 'refused';
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(problemText('NOT_PERMITTED'));
  });

  it('adding: an outage says that the result is not known, and the same form sends the same key', async () => {
    const { send } = await fill();
    mode = 'outage';
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(t('add.unknown'));
    mode = 'ok';
    await send();
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('adding: a lost answer reads the list again', async () => {
    const { send } = await fill();
    mode = 'lost';
    await send();
    const list = await screen.findByRole('list', { name: t('list') });
    expect(list.textContent).toContain(t('target.all'));
    expect(screen.getByRole('alert').textContent).toBe(t('add.unknown'));
  });

  it('adding: offline says that nothing was sent', async () => {
    const { send } = await fill();
    goOffline();
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(t('offline'));
  });

  async function removing(next: () => void) {
    grants = [grant];
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('remove.button')}`) }));
    const dialog = await screen.findByRole('alertdialog');
    next();
    await user.click(within(dialog).getByRole('button', { name: t('remove.confirm') }));
    return dialog;
  }

  it('removing: a refusal stays a refusal', async () => {
    const dialog = await removing(() => (mode = 'refused'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(problemText('NOT_PERMITTED'));
  });

  it('removing: an outage says that the result is not known', async () => {
    const dialog = await removing(() => (mode = 'outage'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(`${t('remove.unknown')}. ${t('retrySafe')}`);
  });

  it('removing: a lost answer of a removal that happened ends as removed', async () => {
    await removing(() => (mode = 'lost'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText(t('empty.text'), { exact: false })).toBeTruthy();
  });

  it('removing: offline says that nothing was sent', async () => {
    const dialog = await removing(goOffline);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('offline'));
  });
});
