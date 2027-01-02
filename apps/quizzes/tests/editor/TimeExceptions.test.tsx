// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';
import { MoreTime } from '../../src/editor/BasicsSection';

// QZ-095: who has more time at a stored quiz.
let i18n: I18n;
const entries = [
  { id: 'e1', target: { type: 'user', userId: 'bart-sub' }, allowance: 'x1.5', userName: 'Bart Student' },
  { id: 'e2', target: { type: 'group', groupId: 'g1' }, allowance: 'unlimited', groupName: null },
];
let stored = entries;
let refusal: object | null = null;
/** The bodies of the PUTs, and how many of the next ones fail on the server's side. */
let sent: unknown[] = [];
let failing = 0;
let down = false;
const calls: string[] = [];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-time:${key}`, options);
const opener = (limit: number) => i18n.t(`quiz-editor:moreTime.${limit > 0 ? 'open' : 'kept'}`);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'https://app');
    calls.push(`${init?.method ?? 'GET'} ${pathname}`);
    const query = new URL(String(input), 'https://app').searchParams;
    if (pathname.endsWith('/students'))
      return json(query.get('q') === 'Cyril' ? [{ id: 'cyril-sub', name: 'Cyril Malý', login: 'cyril' }] : []);
    if ((init?.method ?? 'GET') === 'GET' && down) return json({ type: 'about:blank', title: 'x', status: 503 }, 503);
    if (init?.method === 'PUT') sent.push(JSON.parse(String(init.body)));
    if (init?.method === 'PUT' && failing-- > 0) return json({ type: 'about:blank', title: 'x', status: 503 }, 503);
    if (init?.method === 'PUT') return refusal ? json(refusal, 422) : json({ elements: stored });
    if (init?.method === 'DELETE') {
      stored = stored.filter((e) => !pathname.endsWith(`/${e.id}`));
      return new Response(null, { status: 204 });
    }
    return json({ elements: stored });
  });
});
beforeEach(() => {
  stored = entries;
  refusal = null;
  sent = [];
  failing = 0;
  down = false;
  calls.length = 0;
});
afterEach(cleanup);

const render_ = (limit: number) =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        {/* The editor's field of the limit, where the keyboard goes when the section leaves. */}
        <div data-field="/timeLimit">
          <input aria-label="limit" />
        </div>
        <MoreTime quizId="q1" limit={limit} />
      </QueryClientProvider>
    </I18nextProvider>,
  );

/** The section, opened as the teacher opens it. */
const show = async (limit = 10) => {
  const view = render_(limit);
  fireEvent.click(await screen.findByRole('button', { name: opener(limit) }));
  return view;
};

describe('extra time in the editor', () => {
  it('loads nothing of the list until the teacher opens it', async () => {
    render_(10);
    const open = screen.getByRole('button', { name: opener(10) });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    expect(calls).toEqual([]);
    fireEvent.click(open);
    expect(await screen.findByText(/Bart Student/)).toBeTruthy();
    expect(open.getAttribute('aria-expanded')).toBe('true');
  });

  it('a row says the resulting time with the allowance', async () => {
    await show();
    const row = (await screen.findByText(/Bart Student/)).textContent;
    expect(row).toContain(`${t('allowance.x150')} ${t('minutes', { minutes: 15 })}`);
    expect(screen.getByText(new RegExp(t('target.groupGone'))).textContent).toMatch(
      new RegExp(`${t('allowance.unlimited')}$`),
    );
  });

  it.each(['pick', 'cancel'])(
    'after a choice by mouse (%s) the focus is back on the button that opened it',
    async (end) => {
      const user = userEvent.setup();
      await show();
      await screen.findByText(/Bart Student/);
      const opener = screen.getByRole('button', { name: t('add.user.choose') });
      await user.click(opener);
      await user.type(await screen.findByRole('searchbox'), 'Cyril');
      await user.click(await screen.findByRole('button', { name: /Cyril Malý/ }));
      await user.click(screen.getByRole('button', { name: t(`picker.${end}`) }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
    },
  );

  it('names who has it, also a group that is gone, and removes an entry', async () => {
    await show();
    expect(await screen.findByText(/Bart Student/)).toBeTruthy();
    expect(screen.getByText(new RegExp(t('target.groupGone')))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t('remove.label', { target: t('target.groupGone') }) }));
    await waitFor(() => expect(screen.queryByText(new RegExp(t('target.groupGone')))).toBeNull());
    expect(calls).toContain('DELETE /api/quizzes/q1/time-exceptions/e2');
  });

  const choose = async () => {
    await show();
    await screen.findByText(/Bart Student/);
    fireEvent.click(screen.getByRole('button', { name: t('add.user.choose') }));
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'Cyril' } });
    fireEvent.click(await screen.findByRole('button', { name: /Cyril Malý/ }));
    fireEvent.click(screen.getByRole('button', { name: t('picker.pick') }));
  };

  it('the choice in the picker saves it: nothing chosen waits for another press', async () => {
    await choose();
    await waitFor(() => expect(calls).toContain('PUT /api/quizzes/q1/time-exceptions'));
  });

  it.each([
    ['STUDENT_NOT_FOUND', 'add.studentGone'],
    ['GROUP_NOT_FOUND', 'add.groupGone'],
    ['TIME_EXCEPTION_LIMIT', 'add.full'],
  ])('says the refusal %s in words of its own', async (code, text) => {
    refusal = { type: 'about:blank', title: 'x', status: 422, code: 'VALIDATION_FAILED', errors: [{ code }] };
    await choose();
    expect((await screen.findByRole('alert')).textContent).toBe(t(text));
  });

  it('without a limit: says that what was set before is kept, and offers nothing new', async () => {
    await show(0);
    expect(await screen.findByText(t('waiting'))).toBeTruthy();
    expect(screen.getByText(/Bart Student/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('add.user.choose') })).toBeNull();
  });

  it('without a limit and without entries there is nothing', async () => {
    stored = [];
    const { container } = render_(0);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('a picked person whom a new search no longer shows cannot be confirmed', async () => {
    await show();
    await screen.findByText(/Bart Student/);
    fireEvent.click(screen.getByRole('button', { name: t('add.user.choose') }));
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Cyril' } });
    fireEvent.click(await screen.findByRole('button', { name: /Cyril Malý/ }));
    const confirm = screen.getByRole('button', { name: t('picker.pick') }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.change(search, { target: { value: 'Dana' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Cyril Malý/ })).toBeNull());
    expect(confirm.disabled).toBe(true);
  });

  it('without a limit: removing the last entry moves the keyboard to the field of the limit', async () => {
    stored = entries.slice(0, 1);
    await show(0);
    const remove = await screen.findByRole('button', {
      name: t('remove.label', { target: t('target.user', { name: 'Bart Student' }) }),
    });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole('button', { name: opener(0) })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'limit' })));
  });

  it('without a limit: a list that cannot be read is said, with a retry', async () => {
    down = true;
    render_(0);
    const retry = await screen.findByRole('button', { name: t('retry') });
    expect(screen.getByText(t('error'))).toBeTruthy();
    expect(screen.queryByText(t('waiting'))).toBeNull();
    down = false;
    fireEvent.click(retry);
    expect(await screen.findByText(/Bart Student/)).toBeTruthy();
    expect(screen.getByText(t('waiting'))).toBeTruthy();
  });

  it('a failed add keeps the pick: pressing again sends the same person and value, with no new search', async () => {
    failing = 1;
    await choose();
    const name = t('add.again', { name: 'Cyril Malý', allowance: t('allowance.x150') });
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1]).toEqual({ target: { type: 'user', userId: 'cyril-sub' }, allowance: 'x1.5' });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('a later successful removal takes the error of a failed add away', async () => {
    failing = 1;
    await choose();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: t('remove.label', { target: t('target.groupGone') }) }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
