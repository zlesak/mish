// @vitest-environment jsdom
// #818: a tour whose texts do not come does not start: it says so, and no step shows a key.
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import '@mish/ui/tour';
import { startTour, tourRunning } from '../../src/tour/state';
import { TourGate } from '../../src/tour/TourGate';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('@mish/ui/toast', () => ({ showToast }));
vi.mock('../../../../packages/i18n/locales/cs/tour.json', () => {
  throw new Error('Loading chunk failed.');
});

it('says that the tour did not load, and ends it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <TourGate />
      </MemoryRouter>
    </I18nextProvider>,
  );
  act(() => startTour());
  await waitFor(() => expect(showToast).toHaveBeenCalledWith({ tone: 'danger', title: i18n.t('shell:tour.failed') }));
  expect(tourRunning.get()).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
});
