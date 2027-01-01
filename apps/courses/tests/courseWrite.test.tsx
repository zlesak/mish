// @vitest-environment jsdom
// Storing a course (#1009): a create without an answer, repeated, and the course the server then holds.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthClient } from '@mish/auth';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from './auth';
import { currentLocation, goTo, loadI18n, remote } from './render';

vi.mock('@mish/ui/toast', async (original) => ({
  ...(await original<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

type Course = Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let stored: Course | undefined;
/** The next create is stored and its answer lost. */
let loseCreate: boolean;
/** What the next PUT is answered with instead of being stored. */
let refuse: (() => Response | Promise<Response>) | undefined;
let puts: Course[];

const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), 'https://app').pathname;
  const method = init?.method ?? 'GET';
  const body = () => JSON.parse(String(init?.body)) as Course;
  if (method === 'POST' && path === '/api/courses') {
    // The same key answers with what was stored first.
    const made = { id: 'NEW', version: 1, state: 'draft', ownerIds: ['alice-sub'], ...body(), chapters: [] };
    stored ??= made;
    if (!loseCreate) return json(made, 201);
    loseCreate = false;
    throw new TypeError('Failed to fetch');
  }
  if (path === '/api/courses/NEW') {
    if (method === 'GET') return json(stored);
    puts.push(body());
    if (refuse) return refuse();
    if (body()['version'] !== stored!['version'])
      return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' }, 409);
    return json((stored = { ...stored, ...body(), version: Number(stored!['version']) + 1 }));
  }
  if (path.endsWith('/access-grants')) return json([]);
  return json({ total: 0, page: 0, elements: [] });
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog'), import('@mish/ui/select')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  stored = undefined;
  loseCreate = true;
  refuse = undefined;
  puts = [];
});
afterEach(cleanup);

const name = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
/** A new course whose create has no answer. */
async function lostCreate() {
  const user = userEvent.setup();
  render(remote(i18n, '/courses/new'));
  await user.type(await screen.findByLabelText(new RegExp(t('editor.name'))), 'Hlava');
  await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
  await screen.findByRole('alert');
  const again = () => user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
  return { user, again };
}

describe('a create without an answer, repeated', () => {
  it('unchanged: the editor takes the course as read, with what others changed since', async () => {
    const { again } = await lostCreate();
    stored = { ...stored, description: 'Od Dany', version: 2 };
    await again();
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    await waitFor(() => expect(screen.getByDisplayValue('Od Dany')).toBeTruthy());
    expect(puts).toEqual([]);
  });

  it('changed, and the course changed elsewhere: written over the version the create made, a conflict', async () => {
    const { user, again } = await lostCreate();
    stored = { ...stored, name: 'Jinde', version: 2 };
    await user.type(name(), ' a krk');
    await again();
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
    expect(puts).toEqual([expect.objectContaining({ name: 'Hlava a krk', version: 1 })]);
    expect(stored!['name']).toBe('Jinde');
  });

  it('changed, its edit refused: the next save still goes over the version the create made', async () => {
    const { user, again } = await lostCreate();
    stored = { ...stored, name: 'Jinde', version: 2 };
    refuse = () => json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403);
    await user.type(name(), ' a krk');
    await again();
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    await screen.findByRole('alert');
    refuse = undefined;
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    expect(await screen.findByRole('alertdialog', { name: t('editor.conflict.title') })).toBeTruthy();
    expect(puts.map((put) => put['version'])).toEqual([1, 1]);
    expect(stored!['name']).toBe('Jinde');
  });

  it('changed, its edit stored without an answer: it is found stored, with the owners the course has', async () => {
    const { user, again } = await lostCreate();
    stored = { ...stored, ownerIds: ['alice-sub', 'dana-sub'] };
    refuse = () => {
      stored = { ...stored, ...puts.at(-1), version: 2 };
      throw new TypeError('Failed to fetch');
    };
    await user.type(name(), ' a krk');
    await again();
    await waitFor(() => expect(showToast).toHaveBeenCalledWith({ tone: 'success', title: t('editor.created') }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('changed: the owners the course has by now are not written over', async () => {
    const { user, again } = await lostCreate();
    stored = { ...stored, ownerIds: ['alice-sub', 'dana-sub'] };
    await user.type(name(), ' a krk');
    await again();
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!['ownerIds']).toBeUndefined();
  });

  it('changed, and the edit is refused after the editor was left: the course is there, so it is "not saved"', async () => {
    const { user, again } = await lostCreate();
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    refuse = () => gate.then(() => json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403));
    await user.type(name(), ' a krk');
    await again();
    await waitFor(() => expect(puts).toHaveLength(1));
    void goTo('/courses/NEW');
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW'));
    answer();
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith({
        tone: 'warning',
        title: t('left.notSaved'),
        description: 'Hlava a krk',
      }),
    );
  });
});

/** #1050: the author closes the dialog of the ended sign-in, so the waiting request gets its 401; then signs in again. */
async function giveUpSigningIn() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  getAuthClient().dismissReauthentication();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
}

describe('left while the repeated create is on the way (#1050)', () => {
  const signedOut = () => json({ type: 'x', title: 'x', status: 401, code: 'UNAUTHENTICATED' }, 401);
  it.each(['POST', 'GET'])('signed out on its %s: not known', async (method) => {
    const { again } = await lostCreate();
    const usual = fetchSpy.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      const now = init?.method ?? 'GET';
      if (now === 'POST') await held;
      return now === method && path.startsWith('/api/courses') ? signedOut() : usual(input, init);
    });
    try {
      await again();
      await act(async () => void (await goTo('/courses')));
      await waitFor(() => expect(currentLocation()).toBe('/courses'));
      vi.mocked(showToast).mockClear();
      await act(async () => {
        release();
        await giveUpSigningIn();
      });
      await waitFor(() =>
        expect(vi.mocked(showToast).mock.calls).toEqual([
          [{ tone: 'warning', title: t('left.createUnknown'), description: 'Hlava' }],
        ]),
      );
    } finally {
      fetchSpy.mockImplementation(usual);
    }
  });
});

describe('a save that changes the state, without an answer', () => {
  it('found stored, it is done', async () => {
    const { user, again } = await lostCreate();
    await again();
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    await user.click(await screen.findByRole('button', { name: new RegExp(t('editor.state')) }));
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    refuse = () => {
      stored = { ...stored, ...puts.at(-1), version: 2 };
      throw new TypeError('Failed to fetch');
    };
    await user.click(screen.getByRole('button', { name: t('editor.publish') }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith({ tone: 'success', title: t('editor.saved') }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
