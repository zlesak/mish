import { waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ModelViewer, type ModelViewerHandle } from '../../src/react/ModelViewer';
import { renderWithI18n } from '../i18n';

const takePicture = vi.hoisted(() => vi.fn(async () => ({ error: 'too-large' as const })));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    takePicture = takePicture;
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return null;
    }
    sync() {}
    setMaskOpacity() {}
    setBackground() {
      return Promise.resolve();
    }
    restoreDefaultBackground() {
      return Promise.resolve();
    }
    dispose() {}
  },
}));

const viewer = async (webgl: boolean) => {
  const ref = createRef<ModelViewerHandle>();
  await renderWithI18n(
    <ModelViewer ref={ref} models={[{ id: 'm', url: '/m.glb' }]} activeModelId="m" detectWebGL2={() => webgl} />,
  );
  return ref;
};

describe('takePicture of the viewer handle (#674)', () => {
  it('asks the scene with the options given', async () => {
    const ref = await viewer(true);
    await waitFor(async () => {
      await expect(ref.current!.takePicture!({ view: 'shown' })).resolves.toEqual({ error: 'too-large' });
    });
    expect(takePicture).toHaveBeenLastCalledWith({ view: 'shown' });
  });

  it('has no picture without WebGL 2', async () => {
    const ref = await viewer(false);
    await expect(ref.current!.takePicture!()).resolves.toEqual({ error: 'no-model' });
  });
});
