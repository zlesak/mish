// @vitest-environment jsdom
// #667: an error page reached by a navigation puts the focus on its heading, also with a fragment in the address; a step
// to a fragment of the page already shown (the skip link) leaves the focus where it is.
import { act, cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { ErrorView } from '../../src/errors/ErrorView';
import { fakeKeycloak } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});
afterEach(() => cleanup());

function open(at: string) {
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>home</p> },
      {
        path: '/missing',
        element: (
          <ErrorView kind="not-found" title="Missing" text="Text">
            <button type="button">Elsewhere</button>
          </ErrorView>
        ),
      },
    ],
    { initialEntries: [at] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return router;
}
const heading = () => screen.getByRole('heading', { level: 1 });

describe('the focus of an error page', () => {
  it('is on the heading when the address it is reached by has a fragment', async () => {
    const router = open('/');
    await act(() => router.navigate('/missing#part'));
    expect(document.activeElement).toBe(heading());
  });

  it('is on the heading when such an address is opened directly', () => {
    open('/missing#part');
    expect(document.activeElement).toBe(heading());
  });

  it('stays where it is on a step to a fragment of the page shown', async () => {
    const router = open('/missing');
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    await act(() => router.navigate('/missing#main-content'));
    expect(document.activeElement).toBe(elsewhere);
  });
});
