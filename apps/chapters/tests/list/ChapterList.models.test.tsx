// @vitest-environment jsdom
// #719: the "Obsahuje model" filter with more models than a page: the part says so, a model from the URL outside it
// stays offered under its name.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const models = Array.from({ length: 100 }, (_, i) => ({ id: `m${i + 1}`, name: `Model ${i + 1}` }));
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/models/batch') return json([{ id: 'm150', name: 'Model 150' }]);
  if (url.pathname === '/api/models') return json({ total: 165, page: 0, elements: models });
  return json({ total: 0, page: 0, elements: [] });
});

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/list/ChapterList'), import('../../src/list/FilterFields')]);
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => cleanup());

describe('#719 the model filter of the chapters', () => {
  it('names and offers a model from the URL outside the first hundred; the part says so', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters?model=m150'));
    const chip = i18n.t('chapters:list.filters.chip.model', { name: 'Model 150' });
    expect(await screen.findByText(chip)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('chapters:list.filters.panel')) }));
    await user.click(
      await screen.findByRole('combobox', { name: i18n.t('chapters:list.filters.model') }, { timeout: 10_000 }),
    );
    expect(await screen.findByRole('option', { name: 'Model 150' })).toBeTruthy();
    const note = i18n.t('common:partial.models', { shown: 101, total: 165 });
    expect((await screen.findAllByText(note)).some((e) => e.closest('[role="status"]'))).toBe(true);
    // #910: already searching during the pause before the request, not "nothing found".
    await user.keyboard('zzz');
    expect(screen.getAllByText(i18n.t('common:filterCombo.loading')).length).toBeGreaterThan(0);
    expect(screen.queryByText(i18n.t('common:filterCombo.empty'))).toBeNull();
  });
});
