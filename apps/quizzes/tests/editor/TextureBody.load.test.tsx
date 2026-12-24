// @vitest-environment jsdom
// #527: a scene whose code does not arrive is a message with a retry inside its section; the question stays.
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { TextureBody } from '../../src/editor/TextureBody';
import { loadI18n } from '../render';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 9 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

const model = {
  id: 'm1',
  name: 'Sphere',
  state: 'published',
  model: { id: 'f1' },
  otherTextures: [
    { id: 't1', name: 'Areas', textureFileId: 'tf1', areas: [{ areaId: 'a1', color: '#ff0000', name: 'Pole' }] },
  ],
};

it('keeps the question and offers a retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await loadI18n();
  const question = { type: 'TEXTURE_CLICK', modelId: 'm1', textureId: 't1', areaId: 'a1' };
  render(
    <I18nextProvider i18n={i18n}>
      <TextureBody
        {...({
          question,
          pointer: '/questions/0',
          messages: new Map(),
          model: { status: 'ready', model },
          sceneOpen: true,
          onChange: () => undefined,
          onChoose: () => undefined,
          onToggleScene: () => undefined,
        } as unknown as Parameters<typeof TextureBody>[0])}
      />
    </I18nextProvider>,
  );
  const section = screen.getByRole('region', { name: i18n.t('quiz-editor:texture.sceneLabel') });
  const alert = await within(section).findByRole('alert');
  const part = i18n.t('quiz-editor:texture.sceneLabel');
  expect(within(alert).getByText(i18n.t('common:lazyFailed.partTitle', { part }))).toBeDefined();
  expect(within(alert).getByRole('button', { name: i18n.t('common:lazyFailed.retry') })).toBeDefined();
  expect(screen.getByText('Sphere')).toBeDefined();
});
