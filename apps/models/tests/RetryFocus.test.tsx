// @vitest-environment jsdom
// #443: a successful "Zkusit znovu" of the models listing puts the keyboard on the page's h1 (the shell's PAGE_TITLE_ID,
// tabIndex -1), one that fails again on the new "Zkusit znovu"; nothing moves while it is pending (real TanStack
// queries with held reads). "Zkusit znovu" of a file whose upload broke off gives way to the progress of the new upload:
// the keyboard waits on the row's "Odebrat" (it stays), and goes back to "Zkusit znovu" if the upload breaks off again.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote } from './render';

/** Each upload of a file takes the next answer: a function that resolves or rejects it (held until called). */
const uploads = vi.hoisted(() => ({
  answers: [] as { resolve: (operation: unknown) => void; reject: (error: unknown) => void }[],
}));
vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  return {
    ...actual,
    uploadFile: vi.fn(
      ({ fileName }: { fileName: string }) =>
        new Promise((resolve, reject) => {
          uploads.answers.push({
            resolve: () => resolve({ id: `chk-${fileName}`, kind: 'file-check', state: 'running', created: 'x' }),
            reject,
          });
        }),
    ),
    followOperation: vi.fn(async (id: string) => ({
      reason: 'finished',
      operation: { id, kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: `u-${id}` } },
    })),
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const unavailable = () => json({ type: 'about:blank', title: 'down', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);

let failing: boolean;
let held: Promise<void> | null;
/** A refusal of the model's detail (403, 404). */
let refused: number;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if ((init?.method ?? 'GET') === 'GET' && url.pathname === '/api/models') {
    if (held) await held;
    if (failing) return unavailable();
    return json({ total: 1, page: 0, elements: [{ id: 'm1', name: 'Stehenní kost', state: 'draft' }] });
  }
  if ((init?.method ?? 'GET') === 'GET' && url.pathname === '/api/models/m1') {
    if (held) await held;
    if (refused) return json({ type: 'about:blank', title: 'no', status: refused, code: 'FORBIDDEN' }, refused);
    if (failing) return unavailable();
    return json({ id: 'm1', name: 'Stehenní kost', state: 'draft', ownerId: 'alice-sub', version: 1 });
  }
  return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
});
const listReads = () =>
  fetchSpy.mock.calls.filter(([u]) => new URL(String(u), 'https://app').pathname === '/api/models').length;

let i18n: I18n;
const t = (key: string) => i18n.t(`models:${key}`);
const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  failing = false;
  held = null;
  refused = 0;
  uploads.answers.length = 0;
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

const RETRY = 'Zkusit znovu';
const pressFocused = async (button: HTMLElement) => {
  const user = userEvent.setup();
  button.focus();
  await user.keyboard('{Enter}');
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const hold = () => {
  let release: () => void = () => undefined;
  held = new Promise<void>((resolve) => (release = resolve));
  return () => {
    held = null;
    release();
  };
};

describe('#443 "Zkusit znovu" of the models listing', () => {
  it('a successful retry puts the keyboard on the page h1 once the models are shown, not while pending', async () => {
    failing = true;
    render(remote(i18n, '/models', queryClient()));
    const retry = await screen.findByRole('button', { name: RETRY });
    failing = false;
    const release = hold();
    await pressFocused(retry);
    expect(await screen.findByText(t('list.loading'))).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(document.body);
    release();
    expect(await screen.findByRole('link', { name: 'Stehenní kost' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById(PAGE_TITLE_ID)));
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    failing = true;
    render(remote(i18n, '/models', queryClient()));
    const retry = await screen.findByRole('button', { name: RETRY });
    const before = listReads();
    const release = hold();
    await pressFocused(retry);
    expect(await screen.findByText(t('list.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(listReads()).toBe(before + 1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: RETRY })));
  });
});

describe.each([
  ['detail', '/models/m1'],
  ['edit page', '/models/m1/edit'],
])('"Zkusit znovu" of a model %s that did not load', (_, path) => {
  const title = () => document.getElementById(PAGE_TITLE_ID)!;

  it('loads the model and puts the keyboard on the page h1', async () => {
    failing = true;
    render(remote(i18n, path, queryClient()));
    const retry = await screen.findByRole('button', { name: RETRY });
    expect(screen.getByText(t('detail.error'))).toBeTruthy();
    failing = false;
    const release = hold();
    await pressFocused(retry);
    expect(await screen.findByText(t('detail.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(title().textContent).toContain('Stehenní kost'));
    await waitFor(() => expect(document.activeElement).toBe(title()));
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    failing = true;
    render(remote(i18n, path, queryClient()));
    const retry = await screen.findByRole('button', { name: RETRY });
    const release = hold();
    await pressFocused(retry);
    expect(await screen.findByText(t('detail.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: RETRY })));
  });

  it('a model gone by the retry is the page of content that cannot be opened, with the keyboard on its h1', async () => {
    failing = true;
    render(remote(i18n, path, queryClient()));
    const retry = await screen.findByRole('button', { name: RETRY });
    refused = 404;
    await pressFocused(retry);
    await waitFor(() => expect(title().textContent).toBe(i18n.t('common:unavailable.title')));
    await waitFor(() => expect(document.activeElement).toBe(title()));
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('#993: a 403 is the page of content that cannot be opened, with no retry', async () => {
    refused = 403;
    render(remote(i18n, path, queryClient()));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });
});

describe('#443 "Zkusit znovu" of a file whose upload broke off', () => {
  const removeButton = () => screen.getByRole('button', { name: new RegExp(`^${t('file.remove')}`) });
  async function brokenUpload() {
    const user = userEvent.setup();
    render(remote(i18n, '/models/new', queryClient()));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.upload(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['v 0 0 0\nf 1 1 1\n'], 'femur.obj'),
    );
    await waitFor(() => expect(uploads.answers).toHaveLength(1));
    uploads.answers[0]!.reject(new TypeError('Failed to fetch'));
    const retry = await screen.findByRole('button', { name: new RegExp(`^${RETRY}`) });
    await pressFocused(retry);
    await waitFor(() => expect(uploads.answers).toHaveLength(2));
    return uploads.answers[1]!;
  }

  it('the keyboard waits on the row\'s "Odebrat" while the file uploads, and stays there once it is checked', async () => {
    const again = await brokenUpload();
    expect(screen.queryByRole('button', { name: new RegExp(`^${RETRY}`) })).toBeNull();
    expect(document.activeElement).toBe(removeButton());
    again.resolve(undefined);
    expect(await screen.findByText(t('file.status.clean'))).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(removeButton());
  });

  it('an upload that breaks off again puts the keyboard on the new "Zkusit znovu"', async () => {
    const again = await brokenUpload();
    again.reject(new TypeError('Failed to fetch'));
    const retry = await screen.findByRole('button', { name: new RegExp(`^${RETRY}`) });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });

  it('a user who moved on while it uploaded keeps the focus when it breaks off again', async () => {
    const again = await brokenUpload();
    const name = screen.getByRole('textbox', { name: t('form.name') });
    name.focus();
    again.reject(new TypeError('Failed to fetch'));
    expect(await screen.findByRole('button', { name: new RegExp(`^${RETRY}`) })).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(name);
  });
});
