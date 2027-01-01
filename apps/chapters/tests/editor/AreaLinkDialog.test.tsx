// @vitest-environment jsdom
// What "Propojit text s oblastí modelu" chooses by itself.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { AreaLinkDialog } from '../../src/editor/AreaLinkDialog';
import { loadI18n } from '../render';

let i18n: I18n;
const t = (key: string) => i18n.t(`chapters:${key}`);
beforeAll(async () => {
  i18n = await loadI18n();
  await import('@mish/ui/dialog');
});
afterEach(cleanup);

const only = {
  modelId: 'femur',
  textureId: 'mask',
  areaId: 'a',
  color: '#ff0000',
  modelName: 'Stehenní kost',
  textureName: 'Povrch',
  areaName: 'Chocholík',
};
const dialog = (fresh: boolean) => (
  <I18nextProvider i18n={i18n}>
    <AreaLinkDialog
      request={{ current: null }}
      choices={[only]}
      fresh={fresh}
      onClose={() => undefined}
      onConfirm={() => undefined}
    />
  </I18nextProvider>
);
const value = (label: string) => screen.getByLabelText<HTMLSelectElement>(t(label)).value;

describe('the only model and texture', () => {
  it('are not chosen from an answer kept from before the models changed, and are once it is current', async () => {
    const view = render(dialog(false));
    await screen.findByRole('dialog', { name: t('editor.area.title') });
    expect(value('editor.area.model')).toBe('');
    expect(value('editor.area.texture')).toBe('');
    view.rerender(dialog(true));
    expect(value('editor.area.model')).toBe('femur');
    expect(value('editor.area.texture')).toBe('mask');
  });
});
