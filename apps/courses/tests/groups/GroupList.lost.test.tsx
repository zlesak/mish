// @vitest-environment jsdom
// #679: founding a group without an answer: no claim of a failure, and what was typed (the description too) stays.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Mode = 'ok' | 'refused' | 'outage' | 'offline';
let mode: Mode;
const creates: { key: string | null; body: unknown }[] = [];
const group = { id: 'g1', name: 'Anatomie', description: 'První ročník', version: 1, source: 'manual', members: [] };
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if ((init?.method ?? 'GET') === 'GET')
    return url.pathname === '/api/groups' ? json({ total: 0, page: 0, elements: [] }) : json(group);
  creates.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) });
  if (mode === 'refused') return json({ type: 'about:blank', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
  if (mode === 'outage') return json({}, 503);
  return json(group, 201);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/text-field')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);

describe.each(['cs', 'en'])('#679: founding a group, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    creates.length = 0;
  });
  const field = (key: string) =>
    screen.getByRole<HTMLInputElement>('textbox', { name: (name) => name.startsWith(t(key)) });
  async function create(next: Mode) {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups'));
    await user.click((await screen.findAllByRole('button', { name: t('list.create.open') }))[0]!);
    await screen.findByRole('textbox', { name: (name) => name.startsWith(t('list.create.name')) });
    await user.type(field('list.create.name'), 'Anatomie');
    await user.type(field('list.create.description'), 'První ročník');
    mode = next;
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(next !== 'offline');
    const send = () => user.click(screen.getByRole('button', { name: t('list.create.submit') }));
    await send();
    return { send, online };
  }
  const said = async () => (await screen.findByRole('alert')).textContent;
  const kept = () => {
    expect(field('list.create.name').value).toBe('Anatomie');
    expect(field('list.create.description').value).toBe('První ročník');
  };

  it('a refusal stays a refusal and keeps what was typed', async () => {
    await create('refused');
    expect(await said()).toBe(i18n.t('errors:NOT_PERMITTED'));
    kept();
  });
  it('an outage says that the result is not known; sent again it repeats the same create', async () => {
    const { send } = await create('outage');
    expect(await said()).toBe(t('list.createLost.text'));
    kept();
    mode = 'ok';
    await send();
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(creates).toHaveLength(2);
    expect(creates[1]!.key).toBe(creates[0]!.key);
  });
  it('offline says that nothing was sent; the next send is a new create with what the form holds', async () => {
    const { send, online } = await create('offline');
    expect(await said()).toBe(t('left.offline'));
    kept();
    mode = 'ok';
    online.mockReturnValue(true);
    await send();
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(creates).toHaveLength(1);
  });

  it('offline after a lost create: nothing is sent, and the next send still repeats that create', async () => {
    const { send, online } = await create('outage');
    await screen.findByRole('alert');
    online.mockReturnValue(false);
    fetchSpy.mockClear();
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(t('left.offline'));
    expect(fetchSpy).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    mode = 'ok';
    await send();
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));
    expect(creates[1]!.key).toBe(creates[0]!.key);
  });
});
