// @vitest-environment jsdom
// "Zapsat se kódem" (V11-8, #120; R62, CRS-017/018): the dialog over the list of courses, its form, success, the one text for a wrong code, the 429 with its wait,
// a full group.
import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { browserRemote, browserStep, currentLocation, goTo, loadI18n, remote } from '../render';
import { heldWrites } from '../heldWrites';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let answer: () => Response | Promise<Response>;
let listReads = 0;
/** What the list holds: empty unless a test says a joined group brought a course. */
let courses: unknown[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if ((init?.method ?? 'GET') === 'POST' && url.pathname === '/api/groups/join') return answer();
  if (url.pathname === '/api/courses') {
    listReads++;
    return json({ total: courses.length, page: 0, elements: courses });
  }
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
  courses = [];
  answer = () => json({ groupId: 'g1', name: 'Anatomie 1. ročník' });
});
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);
const posts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST');

describe('joining with a code', () => {
  it('asks for a code before sending anything', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.click(await screen.findByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(t('join.required'))).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('#665: one field that asks the keyboard for capitals and has the focus', async () => {
    render(remote(i18n, '/courses/join'));
    const field = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('join.label')));
    expect(screen.getAllByRole('textbox')).toEqual([field]);
    expect(field.getAttribute('autocapitalize')).toBe('characters');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(field.getAttribute('spellcheck')).toBe('false');
    expect(document.activeElement).toBe(field);
  });

  it('sends the code as typed and says which group the student joined', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), ' abcd-2345 ');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(t('join.done', { name: 'Anatomie 1. ročník' }))).toBeTruthy();
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ code: 'abcd-2345' });
    // The form is gone: the keyboard is on the result, not lost on the page.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement?.textContent).toContain(t('join.done', { name: 'Anatomie 1. ročník' }));
    });
  });

  const join = async (body: Record<string, unknown>) => {
    answer = () => json({ groupId: 'g1', name: 'Anatomie 1. ročník', ...body });
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'ABCD2345');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    await screen.findByText(t('join.done', { name: 'Anatomie 1. ročník' }));
  };

  it('#1057: says whose group it is and links the chapters and courses it opened', async () => {
    await join({
      ownerName: 'Alice Nováková',
      chapters: [{ id: 'c1', name: 'Lebka' }],
      courses: [{ id: 'k1', name: 'Anatomie' }],
    });
    expect(screen.getByText(t('join.teacher', { name: 'Alice Nováková' }))).toBeTruthy();
    expect(screen.getByText(t('join.opened'))).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Lebka' }).getAttribute('href')).toBe('/chapters/c1');
    expect(screen.getByRole('link', { name: 'Anatomie' }).getAttribute('href')).toBe('/courses/k1');
    expect(screen.queryByText(t('join.nothing'))).toBeNull();
  });

  it('#1057: when what it opened could not be read, says where to look and loads the courses anew', async () => {
    listReads = 0;
    await join({ ownerName: null, chapters: null, courses: null });
    expect(screen.getByText(t('join.notRead'))).toBeTruthy();
    expect(screen.queryByText(t('join.nothing'))).toBeNull();
    expect(screen.queryByText(t('join.opened'))).toBeNull();
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
  });

  it('#1057: a group that opened nothing yet is said calmly, without a list', async () => {
    await join({ ownerName: null, chapters: [], courses: [] });
    expect(screen.getByText(t('join.nothing'))).toBeTruthy();
    expect(screen.queryByText(t('join.opened'))).toBeNull();
  });

  it('a wrong code gets the one text that tells nothing about the group, and the field keeps the code', async () => {
    answer = () => json({ type: 'about:blank', title: 'x', status: 422, code: 'JOIN_CODE_INVALID' }, 422);
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    const field = await screen.findByLabelText(new RegExp(t('join.label')));
    await user.type(field, 'WRONG123');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(i18n.t('errors:JOIN_CODE_INVALID'))).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe('WRONG123');
  });

  it.each([
    [1, '1 sekundu'],
    [59, '59 sekund'],
    [60, '1 minutu'],
    [61, '2 minuty'],
    [241, '5 minut'],
    [3600, '60 minut'],
  ])('after too many failures the 429 text says the wait: %i s is %s', async (retryAfterSeconds, wait) => {
    answer = () =>
      json(
        { type: 'about:blank', title: 'x', status: 429, code: 'TOO_MANY_ATTEMPTS', params: { retryAfterSeconds } },
        429,
      );
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'WRONG123');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(`Příliš mnoho neúspěšných pokusů. Zkuste to znovu za ${wait}.`)).toBeTruthy();
  });

  it('a full group (GROUP_FULL) is told as it is', async () => {
    answer = () =>
      json({ type: 'about:blank', title: 'x', status: 422, code: 'GROUP_FULL', params: { maxMembers: 2000 } }, 422);
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'ABCD2345');
    await user.click(screen.getByRole('button', { name: t('join.submit') }));
    expect(await screen.findByText(/2000/)).toBeTruthy();
  });
});

describe('#863: "Zapsat se kódem" is a dialog over the list of courses', () => {
  const dialog = () => screen.queryByRole('dialog', { name: t('join.title') });
  const opener = () => document.querySelector('[data-tour="courses-join"]');
  const open = async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    await user.click((await screen.findAllByRole('button', { name: i18n.t('courses:list.joinByCode') }))[0]!);
    await screen.findByRole('dialog', { name: t('join.title') });
    return user;
  };

  it('closing drops a typed code without asking and returns the keyboard to the button', async () => {
    const user = await open();
    const pressed = screen.getAllByRole('button', { name: i18n.t('courses:list.joinByCode'), hidden: true });
    await user.keyboard('ABCD');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(pressed).toContain(document.activeElement));
  });

  it('nothing closes it while the code is sent; "Přejít na kurzy" closes it over a list read again', async () => {
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const user = await open();
    await user.keyboard('ABCD2345{Enter}');
    await waitFor(() => expect(posts()).toHaveLength(1));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: t('join.close') }));
    expect(dialog()).toBeTruthy();
    const before = listReads;
    await act(async () => release(json({ groupId: 'g1', name: 'Anatomie' })));
    await user.click(await screen.findByRole('button', { name: t('join.toCourses') }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(listReads).toBeGreaterThan(before);
  });

  it("from the empty list, whose button goes with the joined course: the keyboard is on the title's button", async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    await screen.findByText(i18n.t('courses:list.empty.studentTitle'));
    const [, empty] = screen.getAllByRole('button', { name: i18n.t('courses:list.joinByCode') });
    await user.click(empty!);
    await screen.findByRole('dialog', { name: t('join.title') });
    courses = [{ id: 'K', name: 'Mozek', state: 'published', version: 1, ownerIds: [], chapterIds: ['c1'] }];
    await user.keyboard('ABCD2345{Enter}');
    await user.click(await screen.findByRole('button', { name: t('join.toCourses') }));
    await screen.findByRole('link', { name: 'Mozek', hidden: true });
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  });

  it('from the empty list, closed without joining: the keyboard goes back to its button', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    await screen.findByText(i18n.t('courses:list.empty.studentTitle'));
    const [, empty] = screen.getAllByRole('button', { name: i18n.t('courses:list.joinByCode') });
    await user.click(empty!);
    await screen.findByRole('dialog', { name: t('join.title') });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(empty));
  });

  it('/courses/join is the list with the dialog open; closing leaves /courses', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    const shown = await screen.findByRole('dialog', { name: t('join.title') });
    expect(screen.getByRole('heading', { level: 1, hidden: true }).textContent).toBe(i18n.t('courses:list.mine'));
    await user.click(within(shown).getByRole('button', { name: t('join.close') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    expect(dialog()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  });
});

describe('#881: Back closes the dialog opened by its button, and the list stays', () => {
  const dialog = () => screen.queryByRole('dialog', { name: t('join.title') });
  const button = () => document.querySelector<HTMLButtonElement>('[data-tour="courses-join"]')!;
  const course = { id: 'K', name: 'Mozek', state: 'published', version: 1, ownerIds: [], chapterIds: ['c1'] };
  /** The list, come to from another page, with a search; then the dialog by its button. */
  const open = async () => {
    courses = [course];
    const user = userEvent.setup();
    render(browserRemote(i18n, '/courses/groups'));
    await screen.findByRole('heading', { level: 1 });
    await act(async () => void goTo('/courses?q=mo'));
    await screen.findByRole('link', { name: 'Mozek' });
    await user.click(button());
    await screen.findByRole('dialog', { name: t('join.title') });
    return user;
  };
  /** The dialog has the keyboard: Escape goes to it. */
  const dialogReady = async () => {
    const field = within(await screen.findByRole('dialog', { name: t('join.title') })).getByRole('textbox');
    await waitFor(() => expect(document.activeElement).toBe(field));
  };
  const listKept = async () => {
    await waitFor(() => expect(dialog()).toBeNull());
    expect(currentLocation()).toBe('/courses?q=mo');
    await waitFor(() => expect(document.activeElement).toBe(button()));
  };
  /** The entry before the list: nothing of the dialog is between. */
  const oneStepFromGroups = async () => {
    await browserStep(-1);
    await waitFor(() => expect(currentLocation()).toBe('/courses/groups'));
  };

  it('Back closes it over the same list, not read again; Forward opens it again', async () => {
    await open();
    const before = listReads;
    await browserStep(-1);
    await listKept();
    expect(listReads).toBe(before);
    await browserStep(1);
    await screen.findByRole('dialog', { name: t('join.title') });
    expect(currentLocation()).toBe('/courses?q=mo');
  });

  it.each(['the button', 'Escape', 'a press outside'])(
    'closed by %s: no entry of the dialog is left behind',
    async (way) => {
      const user = await open();
      const steps = vi.spyOn(window.history, 'go');
      const close = within(dialog()!).getByRole('button', { name: t('join.close') });
      if (way === 'Escape') await user.keyboard('{Escape}');
      // The dimmed page around the dialog's window.
      else if (way === 'a press outside')
        await user.click(document.body.querySelector<HTMLElement>('[data-placement]')!);
      else await user.click(close);
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await listKept();
      // One step back and nothing added.
      expect(steps.mock.calls).toEqual([[-1]]);
      steps.mockRestore();
      await oneStepFromGroups();
    },
  );

  it('after joining, "Přejít na kurzy", pressed twice, goes one step back', async () => {
    const user = await open();
    await user.keyboard('ABCD2345{Enter}');
    const done = await screen.findByRole('button', { name: t('join.toCourses') });
    const steps = vi.spyOn(window.history, 'go');
    act(() => {
      done.click();
      done.click();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await listKept();
    expect(steps.mock.calls).toEqual([[-1]]);
    steps.mockRestore();
    await oneStepFromGroups();
  });

  it.each(['Back', 'Escape'])(
    'a search still waiting for its pause goes to the list, not to the dialog: closed by %s, it stays and no entry is left',
    async (way) => {
      courses = [course];
      const user = userEvent.setup();
      render(browserRemote(i18n, '/courses/groups'));
      await screen.findByRole('heading', { level: 1 });
      await act(async () => void goTo('/courses'));
      await screen.findByRole('link', { name: 'Mozek' });
      await user.type(screen.getByRole('searchbox'), 'mo');
      await user.click(button());
      await screen.findByRole('dialog', { name: t('join.title') });
      // Longer than the pause: nothing more is written under the dialog.
      const entries = window.history.length;
      await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
      expect(window.history.length).toBe(entries);
      expect(currentLocation()).toBe('/courses?q=mo');
      if (way === 'Back') await browserStep(-1);
      else await user.keyboard('{Escape}');
      await listKept();
      await browserStep(-1);
      await waitFor(() => expect(currentLocation()).toBe('/courses'));
      expect(dialog()).toBeNull();
      await oneStepFromGroups();
    },
  );

  it('the button pressed twice at once opens one dialog, and closing it works', async () => {
    courses = [course];
    const user = userEvent.setup();
    render(browserRemote(i18n, '/courses/groups'));
    await screen.findByRole('heading', { level: 1 });
    await act(async () => void goTo('/courses?q=mo'));
    await screen.findByRole('link', { name: 'Mozek' });
    button().focus();
    const entries = window.history.length;
    act(() => {
      button().click();
      button().click();
    });
    await dialogReady();
    expect(window.history.length).toBe(entries + 1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    await oneStepFromGroups();
  });

  it('a page read again with the dialog open: closed, the keyboard goes to the button', async () => {
    courses = [course];
    const user = userEvent.setup();
    const { unmount } = render(browserRemote(i18n, '/courses?q=mo'));
    await screen.findByRole('link', { name: 'Mozek' });
    await user.click(button());
    await screen.findByRole('dialog', { name: t('join.title') });
    unmount();
    // The same history entry, as after a reload.
    render(remote(i18n, '/courses?q=mo', undefined, BrowserRouter));
    await dialogReady();
    await user.keyboard('{Escape}');
    await listKept();
  });
});

describe('one request per press, and a refusal is said', () => {
  it('joining', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/join'));
    await user.type(await screen.findByLabelText(new RegExp(t('join.label'))), 'ABCD2345');
    const button = () => screen.getByRole('button', { name: t('join.submit') });
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
  });
});
