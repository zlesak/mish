import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { CALLOUTS_STORAGE_KEY } from '../../src/react/AreaCallouts';
import { useCallouts } from '../../src/react/useCallouts';

const areas = [{ textureId: 'parts', color: '#ff0000', label: 'Hlavice' }];
const canvas = document.createElement('canvas');

const setup = (given: Partial<Parameters<typeof useCallouts>[0]> = {}) =>
  renderHook(
    (props: Partial<Parameters<typeof useCallouts>[0]>) =>
      useCallouts({
        areas,
        areaCallouts: true,
        areaLabels: 'names',
        highlightOn: 'main',
        activeTextureId: 'parts',
        activeEntry: { id: 'a', url: '/a.glb', mainTextureUrl: '/a.png' },
        showsModel: true,
        controller: null,
        canvasRef: { current: canvas },
        ...props,
      }),
    { initialProps: given },
  );

const keys = () => canvas.getAttribute('aria-keyshortcuts')!.split(' ');

beforeEach(() => window.localStorage.clear());

describe('useCallouts', () => {
  it('offers them, names the key and remembers the choice', () => {
    const { result } = setup();
    expect(result.current.available).toBe(true);
    expect(result.current.on).toBe(false);
    expect(keys()).toContain('L');
    act(() => result.current.toggle());
    expect(result.current.on).toBe(true);
    expect(window.localStorage.getItem(CALLOUTS_STORAGE_KEY)).toBe('1');
  });

  it('offers none in a quiz, without areas or without a model', () => {
    const { result, rerender } = setup({ highlightOn: 'shown' });
    expect(result.current.available).toBe(false);
    expect(keys()).not.toContain('L');
    rerender({ areas: [] });
    expect(result.current.available).toBe(false);
    rerender({ showsModel: false });
    expect(result.current.available).toBe(false);
  });

  it('calls out every area in the own look of a model without a main texture', () => {
    const { result } = setup({ activeTextureId: null, activeEntry: { id: 'a', url: '/a.glb' } });
    expect(result.current.offeredTexture).toBeUndefined();
    expect(result.current.list).toHaveLength(1);
  });
});
