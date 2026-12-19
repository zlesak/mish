// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { configureAuth, getAuthClient } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeKeycloak, tokensFor } from '../test/auth';
import { startTour, stopTour } from './state';
import { TourGate } from './TourGate';

let i18n: I18n;
const t = (key: string) => i18n.t(key, { ns: 'shell' });
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    fakeKeycloak(tokensFor('a', ['student', 'teacher'], 'A')).environment,
  );
  await getAuthClient().restore();
  await import('@mish/ui/tour');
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
const loaded = new Set<string>();
const pending = new Map<string, Promise<void>>();
function SlowModels() {
  const { key } = useLocation();
  if (!loaded.has(key)) {
    if (!pending.has(key))
      pending.set(
        key,
        new Promise<void>((r) =>
          setTimeout(() => {
            loaded.add(key);
            r();
          }, 300),
        ),
      );
    throw pending.get(key)!;
  }
  return page('/models', ['models-create', 'search']);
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
  await screen.findByRole('dialog', { name: t('tour.steps.welcome.title') });
  for (const id of ['nav', 'account', 'models', 'search', 'chapters']) {
    fireEvent.click(screen.getByRole('button', { name: t('tour.next') }));
    await screen.findByRole('dialog', { name: t(`tour.steps.${id}.title`) }, { timeout: 7000 });
  }
  // Back to "search" on /models: a new history entry, so its page loads again while /chapters (also with a search) stays.
  fireEvent.click(screen.getByRole('button', { name: t('tour.back') }));
  await screen.findByRole('dialog', { name: t('tour.steps.search.title') }, { timeout: 7000 });
  const active = document.querySelector('[data-tour-active]');
  await waitFor(() => expect(active?.isConnected).toBe(true));
  expect(active?.closest('main')?.getAttribute('data-page')).toBe('/models');
}, 30000);
