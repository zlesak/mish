// @vitest-environment jsdom
// Two textures may carry an area of the same name: the list says which texture each one belongs to.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fromModelDetail } from '../../src/adapter/modelDetail';
import { AreaList } from '../../src/react/AreaList';
import { ModelViewer } from '../../src/react/ModelViewer';
import { offeredAreaNames, rowText } from '../areas';
import { renderWithI18n } from '../i18n';

const { areas } = fromModelDetail({
  id: 'm',
  model: { id: 'f' },
  otherTextures: [
    { id: 'a', name: 'Kosti', textureFileId: 'fa', csvContent: '#ff0000;Hlavice\n#00ff00;Krček' },
    { id: 'b', name: 'Úpony', textureFileId: 'fb', csvContent: '#0000ff;Hlavice' },
  ],
})!;

describe('areas of the same name', () => {
  it('are told apart by their texture, other names stay as they are', async () => {
    const user = userEvent.setup();
    await renderWithI18n(<AreaList areas={areas} selected={null} onSelect={() => undefined} />);
    expect(await offeredAreaNames(user)).toEqual(['Hlavice (Kosti)', 'Krček', 'Hlavice (Úpony)']);
  });

  it('are announced with their texture too (#677)', async () => {
    // jsdom has no WebGL: the fallback announces the selection like the stage does, the texture beside the name (#668).
    await renderWithI18n(
      <ModelViewer models={[{ id: 'm', url: '/m.glb' }]} activeModelId="m" areas={areas} highlightedArea={areas[0]} />,
    );
    await screen.findByRole('listbox');
    expect(rowText()).toBe('Vybraná oblast: Hlavice Kosti');
  });

  it('need no texture name when only one of them is offered', async () => {
    const user = userEvent.setup();
    const offered = areas.filter((area) => area.textureId === 'b');
    await renderWithI18n(<AreaList areas={offered} selected={null} onSelect={() => undefined} />);
    expect(await offeredAreaNames(user)).toEqual(['Hlavice']);
  });
});
