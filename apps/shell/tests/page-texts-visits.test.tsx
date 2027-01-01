// @vitest-environment jsdom
// #818: a page whose texts did not come asks for them again on the next visit, the bar over the page does not offer a
// second retry for it, and texts of the fallback language are texts.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, useTranslation } from '@mish/i18n';
import { MissingTexts } from '../src/errors/MissingTexts';
import { WithTexts } from '../src/texts';

const offline = vi.hoisted(() => ({ info: true, landing: true, study: false, asked: 0 }));
const reportBoundaryError = vi.hoisted(() => vi.fn());
vi.mock('../../../packages/i18n/locales/cs/info.json', async (original) => {
  offline.asked++;
  if (offline.info) throw new Error('Loading chunk failed.');
  return original();
});
vi.mock('../../../packages/i18n/locales/cs/study.json', async (original) => {
  if (offline.study) throw new Error('Loading chunk failed.');
  return original();
});
vi.mock('../../../packages/i18n/locales/en/landing.json', async (original) => {
  if (offline.landing) throw new Error('Loading chunk failed.');
  return original();
});
vi.mock('../src/errors/PartFailed', () => ({
  PageFailed: ({ code }: { code?: string }) => (
    <p role="alert">
      failed page<code>{code}</code>
    </p>
  ),
}));
vi.mock('../src/observability/rum', () => ({ reportBoundaryError }));

afterEach(cleanup);

function Title({ namespace }: { namespace: string }) {
  const { t } = useTranslation(namespace);
  return <h1>{t(namespace === 'info' ? 'title' : 'start')}</h1>;
}

const tree = (i18n: Awaited<ReturnType<typeof createI18n>>, namespace: string) => (
  <I18nextProvider i18n={i18n}>
    <MemoryRouter>
      <MissingTexts i18n={i18n} />
      <Suspense fallback={<p>waiting</p>}>
        <WithTexts namespaces={[namespace]}>
          <Title namespace={namespace} />
        </WithTexts>
      </Suspense>
    </MemoryRouter>
  </I18nextProvider>
);
const visit = (i18n: Awaited<ReturnType<typeof createI18n>>, namespace: string) => render(tree(i18n, namespace));

it('offers one retry only, on the page itself, and asks again on the next visit', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  const first = visit(i18n, 'info');
  await screen.findByText('failed page');
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  // Reported once, and nothing is asked for again while the visit goes on.
  expect(reportBoundaryError).toHaveBeenCalledOnce();
  // #993: with the code the page shows.
  const shown = document.querySelector('code')!.textContent;
  expect(shown).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
  expect(reportBoundaryError).toHaveBeenLastCalledWith(expect.any(Error), shown);
  const asked = offline.asked;
  await act(async () => first.rerender(tree(i18n, 'info')));
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(offline.asked).toBe(asked);
  first.unmount();
  // Still away: the failed page again.
  const second = visit(i18n, 'info');
  await screen.findByText('failed page');
  second.unmount();
  offline.info = false;
  await act(async () => void visit(i18n, 'info'));
  await waitFor(() => expect(screen.getByRole('heading').textContent).toBe(i18n.t('info:title')));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('offers no second retry for the texts of "Moje studium" either', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  offline.study = true;
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  visit(i18n, 'study');
  await screen.findByText('failed page');
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  offline.study = false;
});

it('asks again on a step straight from one page without them to another', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  offline.study = true;
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  const needs = (to: string) => (
    <>
      <Link to={to}>{to}</Link>
      <WithTexts key={to} namespaces={['study']}>
        <p>texts of {to}</p>
      </WithTexts>
    </>
  );
  await act(async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/first']}>
          <Suspense fallback={<p>waiting</p>}>
            <Routes>
              <Route path="/first" element={needs('/second')} />
              <Route path="/second" element={needs('/first')} />
            </Routes>
          </Suspense>
        </MemoryRouter>
      </I18nextProvider>,
    );
  });
  await screen.findByText('failed page');
  offline.study = false;
  await act(async () => void fireEvent.click(screen.getByRole('link')));
  await screen.findByText('texts of /first');
});

it('shows the texts of the fallback language, and the bar offers the ones of the language in use', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const i18n = await createI18n({ language: 'en', namespaces: ['shell'] });
  visit(i18n, 'landing');
  await waitFor(() => expect(screen.getByRole('heading').textContent).toBe(i18n.t('landing:start', { lng: 'cs' })));
  expect(screen.queryByText('failed page')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('Some texts could not be loaded.');
});
