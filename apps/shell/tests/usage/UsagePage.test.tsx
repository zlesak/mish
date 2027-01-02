// @vitest-environment jsdom
// The admin's summary of use and its CSV (#1061, AN-071…AN-073).
import type { ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { fakeApi, json, problem } from '../dashboard/fake-api';

let i18n: I18n;
let UsagePage: ComponentType;
let fail = false;
let empty = false;

const month = (m: string, quizStudents: number | null) => ({ month: m, lastRequestPeople: 7, quizStudents });
const count = { published: 3, drafts: 1 };
const summary = () => ({
  computedAt: '2027-01-02T09:00:00Z',
  fromMonth: '2026-02',
  toMonth: '2027-01',
  minStudents: 10,
  content: { chapters: count, models: count, quizzes: count, courses: count },
  months: [month('2026-12', null), month('2027-01', 12)],
  attempts: empty ? { status: 'few', count: null } : { status: 'withheld', count: null },
  readChapters: {
    recording: !empty,
    chapters: empty ? [] : [{ chapterId: 'c1', name: '=HYPERLINK("x");Lebka', students: 11 }],
  },
  courses: {
    truncated: false,
    rows: empty
      ? []
      : [
          {
            courseId: 'k1',
            name: 'Anatomie',
            status: 'shown',
            students: 11,
            attempts: 23,
            averagePercent: 71,
          },
          {
            courseId: 'k2',
            name: '@Seminář',
            status: 'few',
            students: null,
            attempts: null,
            averagePercent: null,
          },
        ],
  },
});

const api = fakeApi({ '/api/analytics/use-summary': () => (fail ? problem(500) : json(summary())) });

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'usage'] });
  const setup = await freshAuth(tokensFor('admin-sub', ['admin'], 'Admin'));
  vi.stubGlobal('fetch', api.spy);
  ({ UsagePage } = await import('../../src/usage/UsagePage'));
  await act(() => setup.client.restore());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  fail = false;
  empty = false;
});

const show = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <UsagePage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`usage:${key}`, values);
const rowOf = (name: string) => screen.getByRole('rowheader', { name }).closest('tr')!;

describe('the summary of use', () => {
  it('has one h1, says "fewer than 10" instead of a small number and why a total is missing', async () => {
    show();
    expect(screen.getByText(t('loading'))).toBeTruthy();
    await screen.findByRole('rowheader', { name: 'Anatomie' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(rowOf('@Seminář')).getByRole('cell').textContent).toBe(t('fewerStudents', { min: 10 }));
    expect(screen.getAllByRole('cell', { name: t('fewer', { min: 10 }) })).toHaveLength(1);
    expect(screen.getAllByText(t('withheldHint', { min: 10 })).length).toBeGreaterThan(0);
  });

  it('downloads the same numbers and limits as a CSV for Czech Excel, formulas made harmless', async () => {
    let blob: Blob | undefined;
    let name = '';
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      blob = b as Blob;
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: t('download') }));
    expect(name).toBe(`mish-${t('fileName')}-2027-01-02.csv`);
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).split('\r\n');
    const few = t('fewer', { min: 10 });
    expect(lines).toContain(`@Seminář;${few};${few};${few}`.replace('@', "'@"));
    expect(lines).toContain('Anatomie;11;23;71');
    expect(lines).toContain(`"'=HYPERLINK(""x"");Lebka";11`);
    expect(lines).toContain(`${t('attempts.title')};${t('withheld')}`);
    expect(lines.some((line) => line.endsWith(`;7;${few}`))).toBe(true);
    expect(lines.some((line) => line.endsWith(';7;12'))).toBe(true);
  });

  it('says what is empty', async () => {
    empty = true;
    show();
    expect(await screen.findByText(t('chapters.empty', { min: 10 }))).toBeTruthy();
    expect(screen.getByText(t('chapters.off'))).toBeTruthy();
    expect(screen.getByText(t('courses.empty'))).toBeTruthy();
  });

  it('offers to try again after a failure', async () => {
    fail = true;
    show();
    const retry = await screen.findByRole('button', { name: t('error.retry') });
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('rowheader', { name: 'Anatomie' })).toBeTruthy());
  });
});
