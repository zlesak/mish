// @vitest-environment jsdom
// What a person can open and why, on their page (#1061, AUTH-029).
import type { ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { fakeApi, json, problem } from '../dashboard/fake-api';

let i18n: I18n;
let PersonAccess: ComponentType<{ personId: string }>;
let answer: () => Response;

const source = (kind: string, over: Record<string, unknown> = {}) => ({
  kind,
  groupId: null,
  groupName: null,
  courseId: null,
  courseName: null,
  courseDraft: false,
  validFrom: null,
  validTo: null,
  ...over,
});
const item = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  status: 'open',
  againFrom: null,
  sources: [source('everyone')],
  ...over,
});
const list = (elements: unknown[], openTotal = elements.length, otherTotal = 0) => ({
  openTotal,
  otherTotal,
  elements,
});
const many = Array.from({ length: 25 }, (_, n) => item(`c${n}`, `Kapitola ${n}`));

const api = fakeApi({ '/api/users/people/bart/access': () => answer() });

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'people'] });
  const setup = await freshAuth(tokensFor('admin-sub', ['admin'], 'Admin'));
  vi.stubGlobal('fetch', api.spy);
  ({ PersonAccess } = await import('../../src/people/PersonAccess'));
  await act(() => setup.client.restore());
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
});

const show = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <PersonAccess personId="bart" />
      </QueryClientProvider>
    </I18nextProvider>,
  );
const region = (key: string) => screen.findByRole('region', { name: i18n.t(`people:access.${key}`) });

describe('AUTH-029: what a person can open', () => {
  it('each chapter and quiz with its sources, linked to the item, the group and the course', async () => {
    answer = () =>
      json({
        byRole: false,
        publicSample: null,
        chapters: list(
          [
            item('c1', 'Lebka', {
              sources: [
                source('group', { groupId: 'g1', groupName: '1. ročník', courseId: 'k1', courseName: 'Anatomie' }),
              ],
            }),
            item('c2', 'Páteř', { status: 'ended', sources: [source('person', { validTo: '2026-12-01T10:00:00Z' })] }),
          ],
          1,
          1,
        ),
        quizzes: list([item('q1', 'Opakování', { sources: [source('no-chapter')] })]),
      });
    show();
    const chapters = await region('chapters');
    const href = (name: string) => within(chapters).getByRole('link', { name }).getAttribute('href');
    expect([href('Lebka'), href('1. ročník'), href('Anatomie')]).toEqual([
      '/chapters/c1',
      '/courses/groups/g1',
      '/courses/k1',
    ]);
    expect(within(chapters).getByText(i18n.t('people:access.status.ended'))).toBeTruthy();
    expect(chapters.textContent).toContain(i18n.t('people:access.person'));
    const quizzes = await region('quizzes');
    expect(quizzes.textContent).toContain(i18n.t('people:access.noChapter'));
    expect(screen.getByText(i18n.t('people:access.only'))).toBeTruthy();
  });

  it('the search by name and "show more" ask the server nothing more', async () => {
    answer = () => json({ byRole: false, publicSample: null, chapters: list(many), quizzes: list([]) });
    show();
    const chapters = await region('chapters');
    expect(within(chapters).getAllByRole('heading', { level: 3 })).toHaveLength(20);
    fireEvent.click(within(chapters).getByRole('button'));
    expect(within(chapters).getAllByRole('heading', { level: 3 })).toHaveLength(25);
    expect(document.activeElement?.textContent).toBe('Kapitola 20');
    const search = screen.getByRole('searchbox', { name: i18n.t('people:access.search') });
    fireEvent.change(search, { target: { value: 'KÁPITOLA 24' } });
    expect(within(chapters).getAllByRole('heading', { level: 3 })).toHaveLength(1);
    fireEvent.change(search, { target: { value: 'mozek' } });
    expect(screen.getByRole('status').textContent).toBe(i18n.t('people:access.notFound'));
    expect(api.requests('/api/users/people/bart/access')).toHaveLength(1);
  });

  it('finds by words in any order and without diacritics', async () => {
    answer = () =>
      json({
        byRole: false,
        publicSample: null,
        chapters: list([item('c1', 'Kosti dolní končetiny')]),
        quizzes: list([]),
      });
    show();
    const chapters = await region('chapters');
    for (const text of ['koncetiny kosti', 'DOLNI  kosti']) {
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
      expect(within(chapters).getAllByRole('heading', { level: 3 }), text).toHaveLength(1);
    }
  });

  it('a block the search empties says so; an empty list says it once', async () => {
    answer = () =>
      json({ byRole: false, publicSample: null, chapters: list([item('c1', 'Lebka')]), quizzes: list([]) });
    show();
    const chapters = await region('chapters');
    const quizzes = await region('quizzes');
    expect(within(quizzes).queryByText(i18n.t('people:empty'))).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mozek' } });
    expect(within(chapters).getByText(i18n.t('people:access.noneHere'))).toBeTruthy();
    expect(within(quizzes).queryByText(i18n.t('people:access.noneHere'))).toBeNull();
  });

  it('a source that starts later and ends has its two days in one bracket', async () => {
    const later = source('person', { validFrom: '2099-01-03T10:00:00Z', validTo: '2099-01-05T10:00:00Z' });
    answer = () =>
      json({
        byRole: false,
        publicSample: null,
        chapters: list([item('c1', 'Lebka', { sources: [later] })]),
        quizzes: list([]),
      });
    show();
    const span = i18n.t('people:access.day.span', { from: '3. 1. 2099', to: '5. 1. 2099' });
    const text = (await region('chapters')).textContent!.replace(/\s/gu, ' ');
    expect(text).toContain(`(${span.replace(/\s/gu, ' ')})`);
    expect(text).not.toContain(') (');
  });

  it('says the public sample, the draft course and from when it opens again', async () => {
    answer = () =>
      json({
        byRole: false,
        publicSample: 'Srdce',
        chapters: list([
          item('c1', 'Lebka', {
            againFrom: '2027-03-01T10:00:00Z',
            sources: [source('everyone', { courseId: 'k1', courseName: 'Anatomie', courseDraft: true })],
          }),
        ]),
        quizzes: list([]),
      });
    show();
    const chapters = await region('chapters');
    expect(chapters.textContent).toContain(`(${i18n.t('people:access.draftCourse')})`);
    expect(chapters.textContent).toContain(i18n.t('people:access.again', { date: '1. 3. 2027' }).split('1')[0]);
    expect(screen.getByText(i18n.t('people:access.publicSample', { name: 'Srdce' }))).toBeTruthy();
  });

  it('is asked for once: not again on focus or when the network comes back', async () => {
    answer = () => json({ byRole: false, publicSample: null, chapters: list([]), quizzes: list([]) });
    show();
    await region('chapters');
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    focusManager.setFocused(undefined);
    expect(api.requests('/api/users/people/bart/access')).toHaveLength(1);
  });

  it('a cut list says so, and a search that finds nothing concludes nothing', async () => {
    answer = () =>
      json({ byRole: false, publicSample: null, chapters: list([item('c1', 'Lebka')], 1200), quizzes: list([]) });
    show();
    const chapters = await region('chapters');
    expect(chapters.textContent).toContain(i18n.t('people:cappedMember', { shown: 1, total: 1200 }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
    expect(screen.getByRole('status').textContent).toBe(i18n.t('people:access.searchCut'));
    expect(within(chapters).queryByText(i18n.t('people:empty'))).toBeNull();
  });

  it('a teacher gets a sentence and no list', async () => {
    answer = () => json({ byRole: true, publicSample: null, chapters: list([]), quizzes: list([]) });
    show();
    expect(await screen.findByText(i18n.t('people:access.byRole'))).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('its own failure with a retry', async () => {
    answer = () => problem(500);
    show();
    expect(await screen.findByText(i18n.t('people:access.failed'))).toBeTruthy();
    answer = () => json({ byRole: false, publicSample: null, chapters: list([]), quizzes: list([]) });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('people:error.retry') }));
    expect(await region('chapters')).toBeTruthy();
  });
});
