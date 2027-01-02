// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';
import TimeExceptions from '../../src/editor/TimeExceptions';

// QZ-095: who has more time at a stored quiz.
let i18n: I18n;
const entries = [
  { id: 'e1', target: { type: 'user', userId: 'bart-sub' }, allowance: 'x1.5', userName: 'Bart Student' },
  { id: 'e2', target: { type: 'group', groupId: 'g1' }, allowance: 'unlimited', groupName: null },
];
let stored = entries;
const calls: string[] = [];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-editor:${key}`, options);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'https://app');
    calls.push(`${init?.method ?? 'GET'} ${pathname}`);
    if (init?.method === 'DELETE') {
      stored = stored.filter((e) => !pathname.endsWith(`/${e.id}`));
      return new Response(null, { status: 204 });
    }
    return json({ elements: stored });
  });
});
beforeEach(() => {
  stored = entries;
  calls.length = 0;
});
afterEach(cleanup);

const show = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <TimeExceptions quizId="q1" />
      </QueryClientProvider>
    </I18nextProvider>,
  );

describe('extra time in the editor', () => {
  it('names who has it, also a group that is gone, and removes an entry', async () => {
    show();
    expect(await screen.findByText(/Bart Student/)).toBeTruthy();
    expect(screen.getByText(new RegExp(t('moreTime.target.groupGone')))).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: t('moreTime.remove.label', { target: t('moreTime.target.groupGone') }) }),
    );
    await waitFor(() => expect(screen.queryByText(new RegExp(t('moreTime.target.groupGone')))).toBeNull());
    expect(calls).toContain('DELETE /api/quizzes/q1/time-exceptions/e2');
  });

  it('asks whom before it sends anything', async () => {
    show();
    await screen.findByText(/Bart Student/);
    fireEvent.click(screen.getByRole('button', { name: t('moreTime.add.submit') }));
    expect(screen.getByRole('alert').textContent).toBe(t('moreTime.add.user.required'));
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });
});
