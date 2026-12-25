import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { ViewerController } from '../../src/scene/ViewerController';

// The code of the picture comes with its first use: how the viewer waits for it (#674).

afterEach(() => {
  vi.doUnmock('../../src/onDemand');
  vi.resetModules();
});

describe('ViewerController.takePicture: the code on demand', () => {
  it('code that did not arrive is asked for again by the next call', async () => {
    let tries = 0;
    vi.doMock('../../src/onDemand', () => {
      if (++tries === 1) throw new Error('offline');
      return { takeModelPicture: async () => ({ error: 'no-model' }) };
    });
    const controller = new ViewerController();
    await expect(controller.takePicture()).resolves.toEqual({ error: 'failed' });
    await expect(controller.takePicture()).resolves.toEqual({ error: 'no-model' });
  });

  // Last: its import never settles, and the module cache keeps waiting for it.
  it('a signal ends the wait for it', async () => {
    vi.doMock('../../src/onDemand', () => new Promise(() => undefined));
    const stop = new AbortController();
    const picture = new ViewerController().takePicture({ signal: stop.signal });
    stop.abort();
    await expect(picture).resolves.toEqual({ error: 'aborted' });
    await expect(new ViewerController().takePicture({ signal: stop.signal })).resolves.toEqual({ error: 'aborted' });
  });
});

describe('ViewerController.showView (#674)', () => {
  beforeEach(() => vi.resetModules());
  const view = { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
  const pose = { position: {}, target: {} };

  function shown(untouched = true) {
    vi.doMock('../../src/onDemand', () => ({ scenePose: () => pose }));
    const controller = new ViewerController();
    const scene = { holdView: () => () => untouched, pictureSource: () => ({ model: {} }), setView: vi.fn() };
    Object.assign(controller, { scene });
    return { controller, scene };
  }

  it('puts the camera where the view says', async () => {
    const { controller, scene } = shown();
    await controller.showView(view);
    expect(scene.setView).toHaveBeenCalledWith(pose);
  });

  it('leaves a camera the user has taken meanwhile', async () => {
    const { controller, scene } = shown(false);
    await controller.showView(view);
    expect(scene.setView).not.toHaveBeenCalled();
  });
});
