// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { json, problem } from '../dashboard/fake-api';

// #1003, AN-070: putting the notice away. A file of its own: the page remembers it once done.
let i18n: I18n;
let Slot: ComponentType;
let TourOffer: ComponentType;
const t = (key: string) => i18n.t(`study:notice.${key}`);
let objection = false;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/analytics/me/data'
    ? json({ objection: { objection, since: null } })
    : problem(404),
);
let client: Awaited<ReturnType<typeof freshAuth>>['client'];

/** A fresh page (its modules remember what was put away) of the same student. */
async function freshPage() {
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  client = setup.client;
  ({ DataNoticeSlot: Slot } = await import('../../src/dataNotice/DataNoticeSlot'));
  ({ TourOfferSlot: TourOffer } = await import('../../src/tour/TourOfferSlot'));
  await act(() => client.restore());
}

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'study', 'tour'] });
});
beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('mish.cookies-ack', '1');
  vi.stubGlobal('fetch', fetchSpy);
  await freshPage();
  objection = false;
});
afterEach(() => {
  cleanup();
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
        </Suspense>
      </QueryClientProvider>
    </I18nextProvider>,
  );
const notice = () => screen.queryByRole('region', { name: t('student.title') });
const offer = () => screen.queryByRole('region', { name: i18n.t('tour:offer.title') });

describe('putting the notice about the data away (AN-070)', () => {
  it('"Skrýt" remembers it for this user in this browser, gives the focus to the page and lets the tour be offered', () => {
    view();
    fireEvent.click(within(notice()!).getByRole('button', { name: t('dismiss') }));
    expect(notice()).toBeNull();
    expect(localStorage.getItem('mish.data-notice.bart-sub')).toBe('1');
    expect(document.activeElement?.id).toBe('main-content');
    expect(offer()).not.toBeNull();
  });

  it('following the way to the objection puts it away too', () => {
    view();
    const link = within(notice()!).getByRole('link', { name: t('objectionLink') });
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(localStorage.getItem('mish.data-notice.bart-sub')).toBe('1');
  });

  it('is gone on the next page, without a request', async () => {
    localStorage.setItem('mish.data-notice.bart-sub', '1');
    view();
    expect(notice()).toBeNull();
    expect(offer()).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('who has already objected is not offered it again', async () => {
    objection = true;
    view();
    await waitFor(() => expect(notice()).toBeNull());
    expect(localStorage.getItem('mish.data-notice.bart-sub')).toBe('1');
    expect(offer()).not.toBeNull();
  });
});
