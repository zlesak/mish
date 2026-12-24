// @vitest-environment jsdom
// The start-up wiring that nothing else runs: what bootstrap hands to @mish/auth.
import { expect, it, vi } from 'vitest';
import type { AuthSettings } from '@mish/auth';

const configureAuth = vi.fn<(settings: AuthSettings) => void>();
const render = vi.fn();
vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  configureAuth,
  startAuth: async () => undefined,
}));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render }) }));
vi.mock('@mish/flags/web', async (original) => ({
  ...(await original<typeof import('@mish/flags/web')>()),
  initWebFlags: async () => undefined,
}));
vi.mock('../src/observability/rum', () => ({ startShellRum: async () => undefined }));

it('the button of a page another person took over says it in the language of the app', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
  expect(configureAuth.mock.calls[0]![0].reloadText?.(false)).toBe('Přihlásil se někdo jiný. Načíst stránku znovu');
  expect(configureAuth.mock.calls[0]![0].reloadText?.(true)).toBe('Odhlásili jste se. Načíst stránku znovu');
}, 30_000);
