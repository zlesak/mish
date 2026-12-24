// #527: the model picker whose code does not arrive is a message the author can close; closing it closes the picker.
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ModelPicker } from '../../src/common/ModelPicker';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});
vi.mock('@mish/api-client/models', () => ({
  useListModels: () => ({ data: undefined }),
  useListModelsByIds: () => ({ data: undefined }),
}));

it('offers a retry and closes', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await createI18n({ language: 'cs' });
  const onClose = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <ModelPicker target={{ subchapterTitle: null }} onSelect={() => undefined} onClose={onClose} />
    </I18nextProvider>,
  );
  await screen.findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
  await userEvent.setup().click(screen.getByRole('button', { name: i18n.t('common:lazyFailed.close') }));
  expect(onClose).toHaveBeenCalledOnce();
});
