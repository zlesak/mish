// @vitest-environment jsdom
// #527: the model under the text whose code does not arrive is a message with a retry in its place.
import { cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { Scene } from '../../src/reader/Scene';

const code = vi.hoisted(() => ({ never: false }));
vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return {
    ...actual,
    lazyRetry: () =>
      actual.lazyRetry(() => (code.never ? new Promise<never>(() => undefined) : Promise.reject(failed))),
  };
});

it('keeps the text around it and offers a retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await createI18n({ language: 'cs' });
  render(
    <I18nextProvider i18n={i18n}>
      <p>text of the chapter</p>
      <Scene {...({} as Parameters<typeof Scene>[0])} />
    </I18nextProvider>,
  );
  await screen.findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
  expect(screen.getByText('text of the chapter')).toBeDefined();
});

it('#764: while its code is on its way, the host’s wait stands in its place, with its reload once it takes long', async () => {
  code.never = true;
  cleanup();
  const i18n = await createI18n({ language: 'cs' });
  render(
    <I18nextProvider i18n={i18n}>
      <Scene {...({} as Parameters<typeof Scene>[0])} Waiting={({ label }) => <button>wait: {label}</button>} />
    </I18nextProvider>,
  );
  expect(await screen.findByRole('button', { name: /^wait:/ })).toBeDefined();
});
