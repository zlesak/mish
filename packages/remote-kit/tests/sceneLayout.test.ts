import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasNoWebGL2, looseSceneRule, revealUnderScene } from '../src/sceneLayout';

const size = (width: number, height: number) => {
  Object.assign(window, { innerWidth: width, innerHeight: height });
};

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.style.fontSize = '';
  document.body.innerHTML = '';
});

describe('a window too low for a stuck scene', () => {
  it.each([
    [390, 600, false],
    [390, 599, true],
    [800, 480, false],
    [800, 479, true],
  ])('%i x %i: loose %s', (width, height, loose) => {
    size(width, height);
    expect(looseSceneRule()()).toBe(loose);
  });

  it('counts in the size of the text and ignores the toolbar of the browser', () => {
    size(390, 640);
    const rule = looseSceneRule();
    expect(rule()).toBe(false);
    size(390, 560);
    expect(rule()).toBe(false);
    document.documentElement.style.fontSize = '32px';
    expect(rule()).toBe(true);
  });
});

it('without a WebGL 2 context there is no WebGL 2', () => {
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  expect(hasNoWebGL2()).toBe(true);
  getContext.mockReturnValue({ getExtension: () => null } as never);
  expect(hasNoWebGL2()).toBe(false);
});

describe('what gets the keyboard under a stuck scene', () => {
  const run = (position: string, top: number) => {
    const scene = document.createElement('div');
    scene.style.position = position;
    scene.getBoundingClientRect = () => ({ bottom: 300 }) as DOMRect;
    const link = document.createElement('a');
    link.getBoundingClientRect = () => ({ top, height: 20 }) as DOMRect;
    const scrollIntoView = vi.fn();
    link.scrollIntoView = scrollIntoView;
    document.body.append(scene, link);
    revealUnderScene({ target: link } as never, scene);
    return scrollIntoView;
  };

  it('comes out from under it', () => {
    expect(run('sticky', 100)).toHaveBeenCalledWith({ block: 'start' });
  });

  it('stays where it is below the scene, or with a scene that does not stick', () => {
    expect(run('sticky', 320)).not.toHaveBeenCalled();
    expect(run('relative', 100)).not.toHaveBeenCalled();
  });
});
