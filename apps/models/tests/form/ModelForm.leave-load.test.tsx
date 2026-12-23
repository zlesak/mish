// @vitest-environment jsdom
// The model form's leave question whose code does not arrive: asked in a plain message, so the author can still leave.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { browserRemote, browserStep, goTo, loadI18n, remote } from '../render';

vi.mock('../../../../packages/ui/src/primitives/Dialog/Dialog', () => ({
  get Dialog(): never {
    throw Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  },
}));

afterEach(cleanup);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
});

it('asks in the message; staying keeps the form, leaving leaves', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ elements: [], total: 0, page: 0 })),
  );
  const i18n = await loadI18n();
  const t = (key: string) => i18n.t(`models:${key}`);
  const user = userEvent.setup();
  render(remote(i18n, '/models/new'));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Rozepsaný');
  await user.click(screen.getByRole('link', { name: 'Informace' }));
  expect((await screen.findByRole('alert')).textContent).toContain(t('form.leave.text'));
  await user.click(screen.getByRole('button', { name: t('form.leave.stay') }));
  await waitFor(() => expect(screen.queryByRole('button', { name: t('form.leave.stay') })).toBeNull());
  expect(screen.getByRole('textbox', { name: t('form.name') })).toHaveProperty('value', 'Rozepsaný');

  await user.click(screen.getByRole('link', { name: 'Informace' }));
  await user.click(await screen.findByRole('button', { name: t('form.leave.leave') }));
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/info'));
});

it('asked about Back, leaving from the message takes the step', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ elements: [], total: 0, page: 0 })),
  );
  const i18n = await loadI18n();
  const t = (key: string) => i18n.t(`models:${key}`);
  const user = userEvent.setup();
  render(browserRemote(i18n, '/models'));
  await act(async () => void (await goTo('/models/new')));
  await user.type(await screen.findByRole('textbox', { name: t('form.name') }), 'Rozepsaný');
  await browserStep(-1);
  await user.click(await screen.findByRole('button', { name: t('form.leave.leave') }));
  // The address changes first, the page follows with a later render.
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models'));
  expect(window.location.pathname).toBe('/models');
});
