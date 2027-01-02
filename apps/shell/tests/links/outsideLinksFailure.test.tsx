// @vitest-environment jsdom
// NAV-031: when the question cannot be loaded, nothing opens and the reader is offered to load the page again.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { OutsideLinkGuard } from '../../src/links/OutsideLinkGuard';
import { outsideLinks, watchOutsideLinks } from '../../src/links/outsideLinks';

const showToast = vi.hoisted(() => vi.fn<(toast: { action?: { label: string; onPress: () => void } }) => void>());
const reloadForRetry = vi.hoisted(() => vi.fn());
vi.mock('@mish/ui/toast', () => ({ showToast }));
vi.mock('../../src/errors/retry', () => ({ reloadForRetry }));
vi.mock('../../src/links/OutsideLinkDialog', () => {
  throw new Error('no connection');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('opens nothing and offers to load the page again', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  watchOutsideLinks();
  render(
    <I18nextProvider i18n={await createI18n({ namespaces: ['shell'] })}>
      <OutsideLinkGuard />
    </I18nextProvider>,
  );
  const link = document.body.appendChild(document.createElement('a'));
  link.href = 'https://www.example.org/';
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  act(() => void link.dispatchEvent(click));
  await waitFor(() => expect(showToast).toHaveBeenCalled(), { timeout: 4000 });
  expect(click.defaultPrevented).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(outsideLinks.link()).toBeNull();
  expect(open).not.toHaveBeenCalled();
  const { action } = showToast.mock.calls[0]![0];
  expect(action?.label).toBe('Načíst stránku znovu');
  expect(reloadForRetry).not.toHaveBeenCalled();
  action!.onPress();
  expect(reloadForRetry).toHaveBeenCalled();
});
