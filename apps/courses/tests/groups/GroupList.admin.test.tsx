// @vitest-environment jsdom
// An admin founds no groups (group.create): the empty listing does not ask for one and has no button for it.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const t = (key: string) => i18n.t(`groups:${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'Carol Správcová')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ total: 0, page: 0, elements: [] }), {
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
}, 60_000);
afterEach(cleanup);

describe('the empty groups of an admin', () => {
  it('says who creates them and offers nothing to press', async () => {
    render(remote(i18n, '/courses/groups'));
    expect(await screen.findByText(t('list.empty.textReadOnly'))).toBeTruthy();
    expect(screen.queryByText(t('list.empty.text'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('list.create.open') })).toBeNull();
  });
});
