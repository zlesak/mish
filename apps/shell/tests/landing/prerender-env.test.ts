// @vitest-environment node
import { expect, it } from 'vitest';
import type { OidcPort } from '@mish/auth';

it('the build-time render can configure the session in Node, with no browser behind `window`', async () => {
  await import('../../src/landing/prerender-env');
  const { configureAuth } = await import('@mish/auth');
  const settings = { authority: 'https://prerender.invalid', clientId: 'mish-spa' };
  expect(() => configureAuth(settings, { port: {} as OidcPort })).not.toThrow();
});
