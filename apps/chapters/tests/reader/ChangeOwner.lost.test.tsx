// @vitest-environment jsdom
// #679: a change of the owner without an answer: no claim of a failure; a change that happened is said as done, also
// when the next try is refused because the version has moved.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { ChangeOwner } from '../../src/reader/ChangeOwner';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const object = { id: 'x1', name: 'Stehenní kost', version: 5, ownerId: 'alice-sub' };
const teachers = {
  elements: [
    { id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
    { id: 'eva-sub', name: 'Eva Třetí', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
  ],
  page: 0,
  size: 50,
  totalElements: 2,
  totalPages: 1,
};

/** What a write meets; `unread`: the answer is lost and the object cannot be read either. */
type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost' | 'unread' | 'blind';
let mode: Mode;
let stored: typeof object;
let collaborators: { userId: string; right: string }[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/users') return json(teachers);
  if (url.pathname.endsWith('/collaborators') && mode === 'ok') return json({ elements: collaborators });
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if ((init?.method ?? 'GET') === 'GET')
    return ['unread', 'outage', 'blind'].includes(mode) ? problem(503, 'SERVICE_UNAVAILABLE') : json(stored);
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  const body = JSON.parse(String(init?.body)) as { ownerId: string; version: number };
  if (body.version !== stored.version) return problem(409, 'VERSION_CONFLICT');
  stored = { ...stored, ownerId: body.ownerId, version: stored.version + 1 };
  if (mode === 'lost' || mode === 'unread') throw new TypeError('Failed to fetch');
  return json(stored);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:owner.${key}`, options);

describe.each(['cs', 'en'])('#679: changing the owner, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    stored = object;
    collaborators = [];
    vi.mocked(showToast).mockClear();
  });
  const changed = vi.fn();
  const unknown = () => `${t('unknown')}. ${i18n.t('chapters:owner.checkState')}`;
  async function confirm(
    next: () => void,
    before?: (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => Promise<unknown>,
  ) {
    changed.mockClear();
    const user = userEvent.setup();
    const client = testQueryClient();
    const element = (shown: typeof object) => (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <ChangeOwner chapter={shown} isAdmin onChanged={changed} />
        </QueryClientProvider>
      </I18nextProvider>
    );
    const view = render(element(object));
    await user.click(screen.getByRole('button', { name: t('button') }));
    const picker = await screen.findByRole('dialog', { name: t('title', { name: object.name }) });
    await user.click(await within(picker).findByRole('button', { name: /Dana/ }));
    await user.click(within(picker).getByRole('button', { name: t('pick') }));
    const dialog = await screen.findByRole('alertdialog');
    await before?.(user, dialog);
    next();
    const press = () => user.click(within(dialog).getByRole('button', { name: t('confirm.button') }));
    await press();
    return { dialog, press, user, show: (shown: typeof object) => view.rerender(element(shown)) };
  }
  const said = async (dialog: HTMLElement) => (await within(dialog).findByRole('alert')).textContent;
  const done = async () => {
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(vi.mocked(showToast)).toHaveBeenCalledWith({
      tone: 'success',
      title: t('done', { name: object.name, owner: 'Dana Svobodová' }),
    });
    expect(changed).toHaveBeenCalled();
  };

  it.each(['cancel', 'x', 'Escape'])(
    'the picker reached by "back" and closed by %s: the keyboard is on the button',
    async (how) => {
      const { user, dialog } = await confirm(() => (mode = 'outage'));
      await said(dialog);
      mode = 'ok';
      await user.click(within(dialog).getByRole('button', { name: t('confirm.back') }));
      const picker = await screen.findByRole('dialog', { name: t('title', { name: object.name }) });
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(picker).getByRole('button', { name: how === 'x' ? t('close') : t('cancel') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('button') })));
    },
  );
  it('a refusal stays a refusal', async () => {
    const { dialog } = await confirm(() => (mode = 'refused'));
    expect(await said(dialog)).toBe(i18n.t('errors:NOT_PERMITTED'));
  });
  it('an outage says that the result is not known', async () => {
    const { dialog } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
  });
  it('offline says that nothing was sent', async () => {
    const { dialog } = await confirm(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    expect(await said(dialog)).toBe(t('offline'));
  });
  it('a lost answer of a change that happened ends as done', async () => {
    await confirm(() => (mode = 'lost'));
    await done();
  });
  it('the next try after a lost answer finds its own change instead of "someone else changed it"', async () => {
    const { dialog, press } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    await press();
    await done();
  });

  /** "Zpět", then another pick. */
  async function pick(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    const picker = await screen.findByRole('dialog', { name: t('title', { name: object.name }) });
    await user.click(await within(picker).findByRole('button', { name }));
    await user.click(within(picker).getByRole('button', { name: t('pick') }));
    return screen.findByRole('alertdialog');
  }
  const conflict = () => t('conflict');
  const notDone = () => {
    expect(vi.mocked(showToast)).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  };

  it('offline sends nothing', async () => {
    fetchSpy.mockClear();
    await confirm(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')).toHaveLength(0);
  });
  it('a 409 after a lost try, when nothing can be read, is not said to be somebody else’s change', async () => {
    const { dialog, press } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'blind';
    await press();
    await waitFor(async () => expect(await said(dialog)).toBe(unknown()));
    notDone();
  });
  it('the same owner two versions on is somebody else’s change, not the lost try', async () => {
    const { dialog, press } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    stored = { ...object, ownerId: 'dana-sub', version: 7 };
    await press();
    await waitFor(async () => expect(await said(dialog)).toContain(conflict()));
    notDone();
  });
  async function reopen(user: ReturnType<typeof userEvent.setup>) {
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: t('button') }));
    const again = await pick(user, /Dana/);
    await user.click(within(again).getByRole('button', { name: t('confirm.button') }));
    return again;
  }
  it('a closed dialog does not forget an undecided try', async () => {
    const { dialog, user } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    await reopen(user);
    await done();
  });
  it('a refused try is forgotten', async () => {
    const { dialog, press, user } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'refused';
    await press();
    await waitFor(async () => expect(await said(dialog)).toContain(i18n.t('errors:NOT_PERMITTED')));
    mode = 'ok';
    stored = { ...object, ownerId: 'dana-sub', version: 6 };
    const again = await reopen(user);
    await waitFor(async () => expect(await said(again)).toContain(conflict()));
    notDone();
  });
  it('another version on the page forgets the lost try', async () => {
    const { dialog, press, show } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    stored = { ...object, ownerId: 'dana-sub', version: 6 };
    show({ ...object, version: 4 });
    await press();
    await waitFor(async () => expect(await said(dialog)).toContain(conflict()));
    notDone();
  });
  it('a pick that was not sent leaves the lost try remembered', async () => {
    const { dialog, user } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    stored = { ...object, ownerId: 'dana-sub', version: 6 };
    await user.click(within(dialog).getByRole('button', { name: t('confirm.back') }));
    const other = await pick(user, /Eva/);
    await user.click(within(other).getByRole('button', { name: t('confirm.back') }));
    const again = await pick(user, /Dana/);
    await user.click(within(again).getByRole('button', { name: t('confirm.button') }));
    await done();
  });

  /** The dialog closed, another person picked and confirmed. */
  async function other(user: ReturnType<typeof userEvent.setup>) {
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: t('button') }));
    const again = await pick(user, /Eva/);
    const press = () => user.click(within(again).getByRole('button', { name: t('confirm.button') }));
    await press();
    return { again, press };
  }
  const earlier = () => t('earlier', { owner: 'Dana Svobodová' });
  const doneForEva = async () => {
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(vi.mocked(showToast)).toHaveBeenCalledWith({
      tone: 'success',
      title: t('done', { name: object.name, owner: 'Eva Třetí' }),
    });
    expect(stored.ownerId).toBe('eva-sub');
  };
  it.each([
    ['', 'ok'],
    [', also when its own answer got lost first', 'outage'],
  ] as const)('another person after a lost but stored change: the earlier try is said%s', async (_, next) => {
    const { dialog, user } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = next;
    const { again, press } = await other(user);
    if (next === 'outage') {
      expect(await said(again)).toBe(unknown());
      mode = 'ok';
      await press();
    }
    await waitFor(async () => expect(await said(again)).toBe(earlier()));
    // The page behind reads the chapter once the dialog closes: it starts again then.
    expect(changed).not.toHaveBeenCalled();
    expect(vi.mocked(showToast)).not.toHaveBeenCalled();
    // The dialog has read the chapter again: the next press goes on.
    await press();
    await doneForEva();
  });
  it.each([
    ['somebody else’s change', false],
    ['the earlier try', true],
  ])('"keep" is cleared after %s: the previous owner is another person now', async (_, lost) => {
    const { dialog, user } = await confirm(
      () => (mode = lost ? 'unread' : 'ok'),
      async (u, d) => {
        if (!lost) stored = { ...object, version: 7 };
        if (!lost) await u.click(within(d).getByRole('checkbox'));
      },
    );
    let shown = dialog;
    if (lost) {
      expect(await said(dialog)).toBe(unknown());
      mode = 'ok';
      await user.click(within(dialog).getByRole('button', { name: t('confirm.back') }));
      shown = await pick(user, /Eva/);
      await user.click(within(shown).getByRole('checkbox'));
      await user.click(within(shown).getByRole('button', { name: t('confirm.button') }));
    }
    await waitFor(async () => expect(await said(shown)).toBe(lost ? earlier() : conflict()));
    expect(within(shown).getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });
  it('one read after "the earlier try" is enough', async () => {
    const { dialog, user } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    fetchSpy.mockClear();
    const { again } = await other(user);
    await waitFor(async () => expect(await said(again)).toBe(earlier()));
    expect(
      fetchSpy.mock.calls.filter(([u, init]) => String(u).endsWith('/api/chapters/x1') && !init?.body),
    ).toHaveLength(1);
  });
  it('right after "the earlier try", the next press goes over the version already read', async () => {
    const { dialog, user } = await confirm(() => (mode = 'unread'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    // The page behind has not read the object again (slow, or the read failed): it still shows the old version.
    const { again, press } = await other(user);
    await waitFor(async () => expect(await said(again)).toBe(earlier()));
    await press();
    await doneForEva();
  });
  it('another person after a lost try that changed nothing is simply made the owner', async () => {
    const { dialog, user } = await confirm(() => (mode = 'outage'));
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    await other(user);
    await doneForEva();
  });
  it.each([
    ['read', 'ok'],
    ['lost', 'lost'],
  ] as const)(
    'a second change after one’s own (answer %s) goes on from it, whatever the page shows',
    async (_, first) => {
      const { user } = await confirm(() => (mode = first));
      await done();
      // The page has not read the object again (slow, or the read failed).
      mode = 'ok';
      vi.mocked(showToast).mockClear();
      await user.click(screen.getByRole('button', { name: t('button') }));
      const again = await pick(user, /Eva/);
      await user.click(within(again).getByRole('button', { name: t('confirm.button') }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(stored.ownerId).toBe('eva-sub');
      expect(vi.mocked(showToast)).toHaveBeenCalledWith({
        tone: 'success',
        title: t('done', { name: object.name, owner: 'Eva Třetí' }),
      });
    },
  );
  it('a refusal for want of the right offers no other try', async () => {
    const { dialog } = await confirm(() => (mode = 'refused'));
    await said(dialog);
    expect(within(dialog).queryByRole('button', { name: t('confirm.button') })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: t('confirm.back') })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog)
          .getAllByRole('button', { name: t('close') })
          .at(-1),
      ),
    );
  });
  it('the keyboard goes back to the button after the change, also in a dialog opened again', async () => {
    const { user } = await confirm(() => (mode = 'refused'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    mode = 'ok';
    await user.click(screen.getByRole('button', { name: t('button') }));
    const again = await pick(user, /Dana/);
    await user.click(within(again).getByRole('button', { name: t('confirm.button') }));
    await done();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('button') })));
  });
  it('the keyboard goes back to the button after the change', async () => {
    await confirm(() => (mode = 'ok'));
    await done();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t('button') })));
  });
  it('a lost try that was to keep the previous owner is not done by a change that did not keep them', async () => {
    const { dialog, press } = await confirm(
      () => (mode = 'outage'),
      (u, d) => u.click(within(d).getByRole('checkbox')),
    );
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    stored = { ...object, ownerId: 'dana-sub', version: 6 };
    await press();
    await waitFor(async () => expect(await said(dialog)).toContain(conflict()));
    notDone();
  });
  it('a lost try that kept the previous owner ends as done when they are a co-author', async () => {
    const { dialog, press } = await confirm(
      () => (mode = 'unread'),
      (u, d) => u.click(within(d).getByRole('checkbox')),
    );
    expect(await said(dialog)).toBe(unknown());
    mode = 'ok';
    collaborators = [{ userId: 'alice-sub', right: 'edit' }];
    await press();
    await done();
  });
  it.each([
    ['ticked', false, 'keptNot'],
    ['cleared', true, 'kept'],
  ] as const)(
    '"keep" %s after a lost but stored change: done, and what became of it is said',
    async (_, first, said_) => {
      const box = (d: HTMLElement) => within(d).getByRole('checkbox');
      const { dialog, press, user } = await confirm(
        () => (mode = 'unread'),
        async (u, d) => (first ? u.click(box(d)) : undefined),
      );
      expect(await said(dialog)).toBe(unknown());
      mode = 'ok';
      collaborators = first ? [{ userId: 'alice-sub', right: 'edit' }] : [];
      await user.click(box(dialog));
      await press();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(vi.mocked(showToast)).toHaveBeenCalledWith({
        tone: 'warning',
        title: t('done', { name: object.name, owner: 'Dana Svobodová' }),
        description: t(`keep.${said_}`),
      });
    },
  );
});
