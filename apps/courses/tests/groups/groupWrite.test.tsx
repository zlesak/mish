// @vitest-environment jsdom
// Storing a group (#1009): a create without an answer is compared with the group as it is read, not with what was sent.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

vi.mock('@mish/ui/toast', async (original) => ({
  ...(await original<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

type Group = Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let stored: Group | undefined;
/** The next create is stored and its answer lost. */
let loseCreate: boolean;
let puts: Group[];
/** Reads of the group get no answer. */
let holdReads: boolean;
/** What a PUT does instead of being stored. */
let lose: (() => void) | undefined;

const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), 'https://app').pathname;
  const method = init?.method ?? 'GET';
  const body = () => JSON.parse(String(init?.body)) as Group;
  if (method === 'POST') {
    const made = { id: 'g1', version: 1, source: 'manual', members: [], ...body() };
    stored ??= made;
    if (!loseCreate) return json(made, 201);
    loseCreate = false;
    throw new TypeError('Failed to fetch');
  }
  if (path !== '/api/groups/g1') return json({ total: 0, page: 0, elements: [] });
  if (method === 'GET') return holdReads ? new Promise<Response>(() => undefined) : json(stored);
  puts.push(body());
  if (lose) {
    lose();
    throw new TypeError('Failed to fetch');
  }
  if (body()['version'] !== stored!['version'])
    return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
  return json((stored = { ...stored, ...body(), version: Number(stored!['version']) + 1 }));
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, values);
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/text-field')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  stored = undefined;
  loseCreate = true;
  puts = [];
  holdReads = false;
  lose = undefined;
  vi.mocked(showToast).mockClear();
});
afterEach(cleanup);

const name = () => screen.getByRole<HTMLInputElement>('textbox', { name: (n) => n.startsWith(t('list.create.name')) });
/** A new group whose create has no answer. */
async function lostCreate() {
  const user = userEvent.setup();
  render(remote(i18n, '/courses/groups'));
  await user.click((await screen.findAllByRole('button', { name: t('list.create.open') }))[0]!);
  await screen.findByRole('textbox', { name: (n) => n.startsWith(t('list.create.name')) });
  await user.type(name(), 'Anatomie');
  const send = () => user.click(screen.getByRole('button', { name: t('list.create.submit') }));
  await send();
  await screen.findByRole('alert');
  return { user, send };
}
const arrived = () => waitFor(() => expect(currentLocation()).toBe('/courses/groups/g1'));

describe('a create without an answer, repeated', () => {
  it('the same text, the group renamed elsewhere: its edit is tried, and the author hears it is not in', async () => {
    const { send } = await lostCreate();
    stored = { ...stored, name: 'Jinde', version: 2 };
    await send();
    await arrived();
    expect(puts).toEqual([{ name: 'Anatomie', description: null, version: 1 }]);
    expect(vi.mocked(showToast).mock.calls).toEqual([
      [expect.objectContaining({ title: t('list.createChanged.title') })],
    ]);
  });

  it('a changed text the group already has: done, nothing written', async () => {
    const { user, send } = await lostCreate();
    stored = { ...stored, name: 'Anatomie 2', version: 2 };
    await user.type(name(), ' 2');
    await send();
    await arrived();
    expect(puts).toEqual([]);
    expect(vi.mocked(showToast).mock.calls).toEqual([[{ tone: 'success', title: t('list.create.done') }]]);
  });
});

describe('a save on the group’s page', () => {
  const field = (key: string) => screen.findByRole<HTMLInputElement>('textbox', { name: (n) => n.startsWith(t(key)) });
  async function edit(key: string, text: string) {
    stored = { id: 'g1', version: 1, source: 'manual', members: [], name: 'Anatomie', description: null };
    const user = userEvent.setup();
    render(remote(i18n, '/courses/groups/g1'));
    await user.type(await field(key), text);
    return () => user.click(screen.getByRole('button', { name: t('detail.edit.submit') }));
  }

  it('the heading takes the answered name while the group cannot be read', async () => {
    const save = await edit('detail.edit.name', ' 2');
    holdReads = true;
    await save();
    expect(await screen.findByRole('heading', { level: 1, name: 'Anatomie 2' })).toBeTruthy();
  });

  it('no answer and a newer version without the typed description: someone else’s, not this save', async () => {
    const save = await edit('detail.edit.description', 'Nový popis');
    lose = () => {
      stored = { ...stored, version: 2 };
    };
    await save();
    expect(await screen.findByRole('alertdialog', { name: t('detail.edit.conflict.title') })).toBeTruthy();
    expect(showToast).not.toHaveBeenCalled();
  });
});
