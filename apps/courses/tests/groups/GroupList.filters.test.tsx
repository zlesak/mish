// @vitest-environment jsdom
// SRC-027: the groups have the search, the filter, the count and the clearing of the other lists, kept in the address
// and sent to `listGroups` as `name` and `source`.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

const asked: string[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  asked.push(url.search);
  return new Response(JSON.stringify({ total: 0, page: 0, elements: [] }), {
    headers: { 'Content-Type': 'application/json' },
  });
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`groups:${key}`, options);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(cleanup);

describe('the search and filter of the groups', () => {
  it('sends the address to the API, counts, and clears everything from an empty search', async () => {
    render(remote(i18n, '/courses/groups?q=kruh&source=moodle'));
    expect(await screen.findByText(t('list.noMatch.title'))).toBeTruthy();
    expect(asked.at(-1)).toContain('name=kruh');
    expect(asked.at(-1)).toContain('source=moodle');
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: t('list.filters.search') }).value).toBe('kruh');
    expect(screen.getByText(t('list.count', { count: 0 }))).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: t('list.filters.clearAll') }).at(-1)!);
    expect(await screen.findByText(t('list.empty.title'))).toBeTruthy();
    expect(currentLocation()).toBe('/courses/groups');
    expect(asked.at(-1)).not.toContain('name=');
  });
});
