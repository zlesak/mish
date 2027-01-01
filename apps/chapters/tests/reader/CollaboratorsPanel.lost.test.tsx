// @vitest-environment jsdom
// #679: co-authors without an answer: no claim of a failure; the list is read again, and what it shows is said.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import CollaboratorsPanel from '../../src/reader/CollaboratorsPanel';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const dana = { userId: 'dana-sub', name: 'Dana Učitelová', login: 'dana', right: 'share' };
const eva = { userId: 'eva-sub', name: 'Eva Třetí', login: 'eva', right: 'share' };

type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost';
let mode: Mode;
let collaborators: (typeof dana)[];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (url.pathname === '/api/users/teachers') return json([{ id: 'eva-sub', name: eva.name, login: 'eva' }]);
  if (url.pathname.endsWith('/impact')) return json({ students: 0, everyone: false, from: null, courses: [] });
  if (method === 'GET') return json({ elements: collaborators });
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  const userId = url.pathname.split('/').pop()!;
  if (method === 'DELETE') collaborators = collaborators.filter((c) => c.userId !== userId);
  else {
    const { right } = JSON.parse(String(init?.body)) as { right: string };
    const held = collaborators.find((c) => c.userId === userId) ?? eva;
    collaborators = [...collaborators.filter((c) => c.userId !== userId), { ...held, right }];
  }
  if (mode === 'lost') throw new TypeError('Failed to fetch');
  return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ elements: collaborators });
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);
const problemText = (code: string) => i18n.t(`errors:${code}`);
const goOffline = () => {
  mode = 'offline';
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
};

describe.each(['cs', 'en'])('#679: the collaborators of a chapter, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    collaborators = [dana];
  });
  let client: ReturnType<typeof testQueryClient>;
  async function panel() {
    const user = userEvent.setup();
    client = testQueryClient();
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <CollaboratorsPanel chapterId="c1" ownerId="alice-sub" />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await screen.findByRole('list', { name: t('collaborators.list') });
    return user;
  }
  const notice = async (title: string) => (await screen.findByRole('group', { name: title })).textContent;

  async function add(next: () => void) {
    const user = await panel();
    await user.click(screen.getByRole('button', { name: t('collaborators.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('collaborators.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'eva');
    await user.click(await within(dialog).findByRole('button', { name: /Eva/ }));
    next();
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.picker.pick') }));
  }

  it('adding: a refusal stays a refusal', async () => {
    await add(() => (mode = 'refused'));
    expect(await notice(t('collaborators.failed'))).toContain(problemText('NOT_PERMITTED'));
  });
  it('adding: an outage says that the result is not known and that trying again is safe', async () => {
    await add(() => (mode = 'outage'));
    expect(await notice(t('collaborators.addUnknown'))).toContain(t('retrySafe'));
  });
  it('adding: offline says that nothing was sent', async () => {
    await add(goOffline);
    expect(await notice(t('collaborators.failed'))).toContain(t('offline'));
  });
  it('adding: a lost answer of an add that happened ends as added', async () => {
    await add(() => (mode = 'lost'));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('collaborators.list') }).textContent).toContain('Eva Třetí'),
    );
    expect(screen.queryByRole('group', { name: t('collaborators.addUnknown') })).toBeNull();
  });

  async function change(next: () => void) {
    const user = await panel();
    await user.click(
      screen.getByRole('button', { name: new RegExp(t('collaborators.right.label', { name: dana.name })) }),
    );
    next();
    await user.click(await screen.findByRole('option', { name: t('collaborators.right.option.edit') }));
  }
  it('changing a right: a refusal stays a refusal', async () => {
    await change(() => (mode = 'refused'));
    expect(await notice(t('collaborators.changeFailed'))).toContain(problemText('NOT_PERMITTED'));
  });
  it('changing a right: an outage says that the result is not known', async () => {
    await change(() => (mode = 'outage'));
    expect(await notice(t('collaborators.changeUnknown'))).toContain(t('retrySafe'));
  });
  it('changing a right: offline says that nothing was sent', async () => {
    await change(goOffline);
    expect(await notice(t('collaborators.changeFailed'))).toContain(t('offline'));
  });
  it('changing a right: a lost answer of a change that happened shows the new right and no failure', async () => {
    await change(() => (mode = 'lost'));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('collaborators.list') }).textContent).toContain(
        t('collaborators.right.option.edit'),
      ),
    );
    expect(screen.queryByRole('group')?.textContent ?? '').not.toContain(t('retrySafe'));
  });

  async function remove(next: () => void) {
    const user = await panel();
    await user.click(screen.getByRole('button', { name: t('collaborators.remove.label', { name: dana.name }) }));
    const dialog = await screen.findByRole('alertdialog');
    next();
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.remove.confirm') }));
    return dialog;
  }
  it('removing: a refusal stays a refusal', async () => {
    const dialog = await remove(() => (mode = 'refused'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(problemText('NOT_PERMITTED'));
  });
  it('removing: an outage says that the result is not known', async () => {
    const dialog = await remove(() => (mode = 'outage'));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      `${t('collaborators.remove.unknown')}. ${t('retrySafe')}`,
    );
  });
  it('removing: offline says that nothing was sent', async () => {
    const dialog = await remove(goOffline);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('offline'));
  });
  it('removing: a lost answer of a removal that happened ends as removed', async () => {
    await remove(() => (mode = 'lost'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText(t('collaborators.empty'))).toBeTruthy();
  });

  it.each(['cancel', 'x', 'Escape'])(
    'removing: the button gone meanwhile, the dialog closed by %s: the keyboard is on the heading of the panel',
    async (how) => {
      const user = await panel();
      await user.click(screen.getByRole('button', { name: t('collaborators.remove.label', { name: dana.name }) }));
      const dialog = await screen.findByRole('alertdialog');
      collaborators = [];
      await act(() => client.invalidateQueries());
      if (how === 'Escape') await user.keyboard('{Escape}');
      else {
        const name = t(how === 'x' ? 'collaborators.remove.close' : 'collaborators.remove.cancel');
        await user.click(within(dialog).getByRole('button', { name }));
      }
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('collaborators.title') }));
    },
  );

  it('adding: an add that is not confirmed does not take the keyboard at a later change of the list', async () => {
    await add(() => (mode = 'outage'));
    await screen.findByRole('group', { name: t('collaborators.addUnknown') });
    mode = 'ok';
    const user = userEvent.setup();
    const right = screen.getByRole('button', {
      name: new RegExp(t('collaborators.right.label', { name: dana.name })),
    });
    await user.click(right);
    await user.click(await screen.findByRole('option', { name: t('collaborators.right.option.edit') }));
    await waitFor(() => expect(right.textContent).toContain(t('collaborators.right.option.edit')));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: t('collaborators.add') }));
  });
  it('removing: an unconfirmed removal leaves no claim on the keyboard for a later change of the list', async () => {
    collaborators = [dana, eva];
    const dialog = await remove(() => (mode = 'outage'));
    await within(dialog).findByRole('alert');
    const user = userEvent.setup();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    mode = 'ok';
    const select = screen.getByRole('button', {
      name: new RegExp(t('collaborators.right.label', { name: eva.name })),
    });
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: t('collaborators.right.option.edit') }));
    await waitFor(() => expect(select.textContent).toContain(t('collaborators.right.option.edit')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(document.activeElement).toBe(select);
  });

  it('offline sends no change', async () => {
    fetchSpy.mockClear();
    await change(goOffline);
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')).toHaveLength(0);
  });
});
