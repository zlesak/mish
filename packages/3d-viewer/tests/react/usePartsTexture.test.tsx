import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerController } from '../../src/scene/ViewerController';
import { PARTS_TEXTURE_STORAGE_KEY } from '../../src/react/partsTexture';
import { usePartsTexture, usePartsTextureSync } from '../../src/react/usePartsTexture';

const areas = [{ textureId: 'parts', color: '#ff0000', label: 'Hlavice' }];

type Props = { allowed: boolean; activeTextureId: string | null; activeModelId?: string };

function setup() {
  const setPartsTextureMode = vi.fn();
  const controller = { setPartsTextureMode } as unknown as ViewerController;
  const hook = renderHook(
    (props: Props) => {
      const parts = usePartsTexture();
      return { parts, ...usePartsTextureSync(parts, { controller, areas, activeModelId: 'a', ...props }) };
    },
    { initialProps: { allowed: true, activeTextureId: 'parts' } as Props },
  );
  return { ...hook, setPartsTextureMode };
}

beforeEach(() => window.localStorage.clear());

describe('usePartsTexture', () => {
  it('tells the controller nothing until the mode is not "as-is", and remembers it', () => {
    const { result, rerender, setPartsTextureMode } = setup();
    expect(setPartsTextureMode).not.toHaveBeenCalled();
    act(() => result.current.parts.change('over-main'));
    expect(window.localStorage.getItem(PARTS_TEXTURE_STORAGE_KEY)).toBe('over-main');
    rerender({ allowed: false, activeTextureId: 'parts' });
    expect(setPartsTextureMode.mock.calls).toEqual([['over-main'], ['as-is']]);
  });

  it('shows "as-is" and says why when the scene could not do it', () => {
    const { result } = setup();
    act(() => result.current.parts.change('over-main'));
    act(() => result.current.parts.onAsIs());
    expect(result.current.shownMode).toBe('as-is');
    expect(result.current.note).toBe('failed');
    act(() => result.current.parts.change('over-main'));
    act(() => result.current.parts.onUnavailable('a', 'parts', ['#ff0000']));
    expect(result.current.shownMode).toBe('as-is');
    expect(result.current.note).toBe('texture');
    expect(result.current.parts.mode).toBe('over-main');
  });

  it('keeps the choice for the texture of another model with the same areas', () => {
    const { result, rerender } = setup();
    act(() => result.current.parts.onUnavailable('a', 'parts', ['#ff0000']));
    expect(result.current.note).toBe('texture');
    rerender({ allowed: true, activeTextureId: 'parts', activeModelId: 'b' });
    expect(result.current.note).toBeNull();
  });

  it('has no choice for a texture without areas', () => {
    const { result, rerender } = setup();
    rerender({ allowed: true, activeTextureId: 'other' });
    expect(result.current.note).toBe('texture');
    rerender({ allowed: true, activeTextureId: null });
    expect(result.current.note).toBeNull();
  });

  it('forgets what the old scene said', () => {
    const { result, setPartsTextureMode } = setup();
    act(() => result.current.parts.change('over-main'));
    act(() => {
      result.current.parts.onAsIs();
      result.current.parts.onUnavailable('a', 'parts', ['#ff0000']);
    });
    act(() => result.current.parts.forget());
    expect(result.current.note).toBeNull();
    expect(result.current.shownMode).toBe('over-main');
    expect(setPartsTextureMode).toHaveBeenLastCalledWith('over-main');
  });
});
