// @vitest-environment jsdom
// #527: the model under the text whose code does not arrive is a message with a retry in its place.
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { Scene } from '../../src/reader/Scene';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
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
