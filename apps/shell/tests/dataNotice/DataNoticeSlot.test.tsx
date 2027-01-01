// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { json, problem } from '../dashboard/fake-api';

// #1003: the short notice about the data on learning at the first sign-in (AN-070). One persona per file.
let i18n: I18n;
let Slot: ComponentType;
let TourOffer: ComponentType;
let startTour: () => void;
let stopTour: () => void;
const t = (key: string) => i18n.t(`study:notice.${key}`);
let objection = false;
let answer: () => Response = () => json({ objection: { objection, since: null } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/analytics/me/data' ? answer() : problem(404),
);
let CookieNotice: ComponentType;

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'study', 'tour'] });
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  vi.stubGlobal('fetch', fetchSpy);
  ({ DataNoticeSlot: Slot } = await import('../../src/dataNotice/DataNoticeSlot'));
  ({ TourOfferSlot: TourOffer } = await import('../../src/tour/TourOfferSlot'));
  ({ startTour, stopTour } = await import('../../src/tour/state'));
  ({ CookieNotice } = await import('../../src/cookies/CookieNotice'));
  await act(() => setup.client.restore());
});
beforeEach(() => {
  objection = false;
  answer = () => json({ objection: { objection, since: null } });
  localStorage.setItem('mish.cookies-ack', '1');
});
afterEach(() => {
  cleanup();
  act(() => stopTour());
  localStorage.clear();
  fetchSpy.mockClear();
});

const view = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <Suspense fallback={null}>
          <main id="main-content" tabIndex={-1}>
            <Slot />
            <TourOffer />
          </main>
          <CookieNotice />
        </Suspense>
      </QueryClientProvider>
    </I18nextProvider>,
  );
const notice = () => screen.queryByRole('region', { name: t('student.title') });
const offer = () => screen.queryByRole('region', { name: i18n.t('tour:offer.title') });

// The order of these tests matters for the ones that put the notice away: the module remembers it for the page.
describe('the notice about the data on learning (AN-070)', () => {
  it('waits for the cookie strip, and the offer of the tour waits for it', async () => {
    localStorage.removeItem('mish.cookies-ack');
    view();
    expect(notice()).toBeNull();
    expect(offer()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    // The strip put away, the notice comes; the offer of the tour still waits.
    fireEvent.click(screen.getByRole('button', { name: i18n.t('shell:cookies.ok') }));
    await waitFor(() => expect(notice()).not.toBeNull());
    expect(offer()).toBeNull();
  });

  it('says what is recorded, who sees it and how to object, and leads to both', async () => {
    const shown = view();
    await waitFor(() => expect(notice()).not.toBeNull());
    const region = within(notice()!);
    for (const part of ['results', 'analytics', 'objection'])
      expect(region.getByText(t(`student.${part}`))).toBeTruthy();
    expect(region.getByRole('link', { name: t('objectionLink') }).getAttribute('href')).toBe('/profile#learning-data');
    expect(region.getByRole('link', { name: t('more') }).getAttribute('href')).toBe('/info#learning-analytics');
    expect(offer()).toBeNull();
    // Announced, without taking the focus; not a dialog.
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain(t('student.title')),
    );
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    shown.unmount();
  });

  it('stays when the state of the objection cannot be read', async () => {
    answer = () => problem(500);
    view();
    await waitFor(() => expect(notice()).not.toBeNull());
  });

  it('is not shown while the tour runs', async () => {
    view();
    await waitFor(() => expect(notice()).not.toBeNull());
    act(() => startTour());
    expect(notice()).toBeNull();
  });
});
