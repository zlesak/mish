// @vitest-environment jsdom
// "Zapsat se kódem" (V11-8, #120; R62, CRS-017/018): the form, success, the one text for a wrong code, the 429 with its wait,
// a full group.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let answer: () => Response;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if ((init?.method ?? 'GET') === 'POST' && url.pathname === '/api/groups/join') return answer();
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('erik-sub', ['student'], 'erik')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  fetchSpy.mockClear();
  answer = () => json({ groupId: 'g1', name: 'Anatomie 1. ročník' });
});
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);
const posts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST');

describe('joining with a code', () => {
  it('asks for a code before sending anything', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/zapis'));
    await user.click(await screen.findByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(t('join.required'))).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('sends the code as typed and says which group the student joined', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/zapis'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), ' abcd-2345 ');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(t('join.done', { name: 'Anatomie 1. ročník' }))).toBeTruthy();
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ code: 'abcd-2345' });
    expect(screen.getByRole('link', { name: t('join.toChapters') }).getAttribute('href')).toBe('/chapters');
    // The form is gone: the keyboard is on the result, not lost on the page.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement?.contains(screen.getByRole('link', { name: t('join.toChapters') }))).toBe(true);
    });
  });

  it('a wrong code gets the one text that tells nothing about the group, and the field keeps the code', async () => {
    answer = () => json({ type: 'about:blank', title: 'x', status: 422, code: 'JOIN_CODE_INVALID' }, 422);
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/zapis'));
    const field = await screen.findByLabelText(new RegExp(t('join.label')));
    await user.type(field, 'WRONG123');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(i18n.t('errors:JOIN_CODE_INVALID'))).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe('WRONG123');
  });

  it('after too many failures the 429 text with the wait is shown', async () => {
    answer = () =>
      json(
        { type: 'about:blank', title: 'x', status: 429, code: 'TOO_MANY_ATTEMPTS', params: { retryAfterSeconds: 120 } },
        429,
      );
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/zapis'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'WRONG123');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    await waitFor(() => expect(screen.getByText(/120/)).toBeTruthy());
  });

  it('a full group (GROUP_FULL) is told as it is', async () => {
    answer = () =>
      json({ type: 'about:blank', title: 'x', status: 422, code: 'GROUP_FULL', params: { maxMembers: 2000 } }, 422);
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/zapis'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'ABCD2345');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(/2000/)).toBeTruthy();
  });
});
