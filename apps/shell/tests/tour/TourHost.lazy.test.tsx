// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { configureAuth, getAuthClient } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
// Loaded with the file, not in beforeAll: on a loaded machine this import alone can outlast the hook's time limit.
import '@mish/ui/tour';
import { fakeKeycloak, tokensFor } from '../auth';
import { startTour, stopTour } from '../../src/tour/state';
import { TourGate } from '../../src/tour/TourGate';

let i18n: I18n;
const t = (key: string) => i18n.t(key, { ns: 'shell' });
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    fakeKeycloak(tokensFor('a', ['student', 'teacher'], 'A')).environment,
  );
  await getAuthClient().restore();
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  act(() => stopTour());
});
const page = (path: string, targets: string[]) => (
  <main id="main-content" data-page={path}>
    {targets.map((n) => (
      <div key={n} data-tour={n}>
        {n}
      </div>
    ))}
  </main>
);
// A remote's page loads lazily: under the router's transition the old page stays on screen until the new one is ready.
// #497: the test itself says when a page has loaded (no timer), so the old page is still there for as long as the test
// looks, however slow the runner.
const loaded = new Set<string>();
const pending = new Map<string, Promise<void>>();
/** Loads the page that is waiting (one at a time). */
const loads: (() => void)[] = [];
function SlowModels() {
  const { key } = useLocation();
  if (!loaded.has(key)) {
    if (!pending.has(key))
      pending.set(
        key,
        new Promise<void>((r) =>
          loads.push(() => {
            loaded.add(key);
            r();
          }),
        ),
      );
    throw pending.get(key)!;
  }
  return page('/models', ['models-create', 'search']);
}
/** Waits until /models is loading, checks the step does not show meanwhile, then lets the page load. */
async function loadModels(waiting: string) {
  await waitFor(() => expect(loads).toHaveLength(1));
  await act(async () => undefined);
  expect(screen.queryByRole('dialog', { name: t(`tour:steps.${waiting}.title`) })).toBeNull();
  act(() => loads.shift()!());
}
it('a step on a lazily loaded page waits for the router: during the transition the old page with the same target stays (#456)', async () => {
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/chapters']}>
        <Suspense fallback={<p>loading</p>}>
          <Routes>
            <Route path="/dashboard" element={page('/dashboard', ['nav', 'account'])} />
            <Route path="/models" element={<SlowModels />} />
            <Route path="/chapters" element={page('/chapters', ['chapters-create', 'chapters-list', 'search'])} />
          </Routes>
        </Suspense>
        <TourGate />
      </MemoryRouter>
    </I18nextProvider>,
  );
  act(() => startTour());
  await screen.findByRole('dialog', { name: t('tour:steps.welcome.title') });
  for (const id of ['nav', 'account', 'models', 'search', 'chapters']) {
    fireEvent.click(screen.getByRole('button', { name: t('tour:next') }));
    if (id === 'models') await loadModels(id);
    await screen.findByRole('dialog', { name: t(`tour:steps.${id}.title`) });
  }
  // Back to "search" on /models: a new history entry, so its page loads again while /chapters (also with a search) stays.
  fireEvent.click(screen.getByRole('button', { name: t('tour:back') }));
  await loadModels('search');
  await screen.findByRole('dialog', { name: t('tour:steps.search.title') });
  // The highlight comes in an effect, after the dialog: look for it again on every try (#573).
  await waitFor(() =>
    expect(document.querySelector('[data-tour-active]')?.closest('main')?.getAttribute('data-page')).toBe('/models'),
  );
});
