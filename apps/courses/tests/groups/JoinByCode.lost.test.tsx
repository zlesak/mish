// @vitest-environment jsdom
// #679: joining by a code without an answer: no claim of a failure, and the code field is not marked wrong.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Mode = 'ok' | 'refused' | 'outage' | 'offline';
let mode: Mode;
const fetchSpy = vi.fn(async (_input?: RequestInfo | URL, _init?: RequestInit) => {
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (mode === 'refused') return json({ type: 'about:blank', title: 'x', status: 422, code: 'JOIN_CODE_INVALID' }, 422);
  if (mode === 'outage') return json({}, 503);
  return json({ groupId: 'g1', name: 'Anatomie' });
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('erik-sub', ['student'], 'erik')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);

describe.each(['cs', 'en'])('#679: joining a group by its code, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
  });
  async function join(next: Mode) {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    const field = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('join.label')));
    await user.type(field, 'ABCD2345');
    mode = next;
    if (next === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const send = () => user.click(screen.getByRole('button', { name: t('join.submit') }));
    await send();
    return { field, send };
  }

  it('a refusal stays a refusal of the code', async () => {
    const { field } = await join('refused');
    expect(await screen.findByText(i18n.t('errors:JOIN_CODE_INVALID'))).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });
  it('an outage says that the result is not known; the same code sent again ends well', async () => {
    const { field, send } = await join('outage');
    expect((await screen.findByRole('alert')).textContent).toBe(t('join.unknown'));
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    expect(field.value).toBe('ABCD2345');
    mode = 'ok';
    await send();
    expect(await screen.findByText(t('join.done', { name: 'Anatomie' }))).toBeTruthy();
  });
  it('offline says that nothing was sent', async () => {
    const { field } = await join('offline');
    expect((await screen.findByRole('alert')).textContent).toBe(t('left.offline'));
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('offline sends nothing', async () => {
    fetchSpy.mockClear();
    await join('offline');
    // The list behind the dialog is read; nothing is sent.
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  });
});
