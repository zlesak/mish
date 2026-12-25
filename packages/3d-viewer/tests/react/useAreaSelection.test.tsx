import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  resolveArea,
  useAreaSelection,
  useDropForGood,
  useSceneSelection,
  useSelectionDrops,
} from '../../src/react/useAreaSelection';
import type { ViewerArea } from '../../src/react/areas';

const head: ViewerArea = { textureId: 'parts', color: '#ff0000', label: 'Hlavice' };
const neck: ViewerArea = { textureId: 'parts', color: '#00ff00', label: 'Krček' };
const models = [{ id: 'a', url: '/a.glb', mainTextureUrl: '/a.png' }];

describe('useAreaSelection', () => {
  it("keeps the own selection until another model, and gives way to the host's", () => {
    const onModelSwitch = vi.fn();
    const { result, rerender } = renderHook(
      (props: { activeModelId: string; highlightedArea?: ViewerArea | null }) =>
        useAreaSelection({ highlightedArea: undefined, ...props, onModelSwitch }),
      { initialProps: { activeModelId: 'a' } as { activeModelId: string; highlightedArea?: ViewerArea | null } },
    );
    act(() => result.current.setSelected(head));
    expect(result.current.current).toBe(head);
    rerender({ activeModelId: 'a', highlightedArea: null });
    expect(result.current.current).toBeNull();
    rerender({ activeModelId: 'b' });
    expect(result.current.selected).toBeNull();
    expect(onModelSwitch).toHaveBeenCalledOnce();
  });

  it('starts with the area it is given', () => {
    const { result } = renderHook(() =>
      useAreaSelection({ activeModelId: 'a', highlightedArea: undefined, initial: neck }),
    );
    expect(result.current.current).toBe(neck);
  });
});

describe('resolveArea', () => {
  it('finds the area asked for, and warns of an unknown one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveArea([head], { modelId: 'a', textureId: 'parts', color: '#ff0000' })).toBe(head);
    expect(resolveArea([head], { modelId: 'a', textureId: 'parts', color: '#123456' })).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('useDropForGood', () => {
  it('drops the selection on another model, and on another texture the areas of the others', () => {
    let selected: ViewerArea | null = head;
    const set = (update: (value: ViewerArea | null) => ViewerArea | null) => {
      selected = update(selected);
    };
    const { rerender } = renderHook(({ model, texture }) => useDropForGood(model, texture, set), {
      initialProps: { model: 'a', texture: 'parts' as string | null | undefined },
    });
    rerender({ model: 'a', texture: undefined });
    expect(selected).toBe(head);
    rerender({ model: 'a', texture: 'parts' });
    expect(selected).toBe(head);
    rerender({ model: 'a', texture: 'other' });
    expect(selected).toBeNull();
    selected = head;
    rerender({ model: 'b', texture: 'other' });
    expect(selected).toBeNull();
  });
});

describe('the selection of the scene', () => {
  const setup = (onAreaSelect = vi.fn()) => {
    const latestRef = { current: { onAreaSelect, models, activeModelId: 'a' } };
    const hook = renderHook(
      (props: { activeTextureId: string; correctArea?: ViewerArea }) => {
        const settings = {
          models,
          activeModelId: 'a',
          highlightedArea: undefined,
          correctArea: undefined,
          onAreaSelect,
          ...props,
        };
        const selection = useSceneSelection({ ...settings, initialSelected: null }, latestRef);
        useSelectionDrops(settings, selection, latestRef);
        return selection;
      },
      { initialProps: { activeTextureId: 'parts' } as { activeTextureId: string; correctArea?: ViewerArea } },
    );
    return { ...hook, onAreaSelect };
  };

  it('selects, draws again what failed and tells the host', () => {
    const { result, onAreaSelect } = setup();
    const retry = vi.fn(() => true);
    result.current.retryRef.current = retry;
    result.current.pendingRef.current = { modelId: 'b', textureId: 'parts', color: '#ff0000' };
    act(() => result.current.selectArea(head));
    expect(result.current.highlight).toBe(head);
    expect(retry).toHaveBeenCalledWith(head);
    expect(result.current.pendingRef.current).toBeNull();
    expect(onAreaSelect).toHaveBeenCalledWith(head, undefined);
  });

  it('says of a click that hit no area, and forgets a failed highlight with the next one', () => {
    const { result, rerender } = setup();
    act(() => result.current.selectArea(null, { modelId: 'a', textureId: 'parts', color: '#000', questionId: null }));
    expect(result.current.unmatchedPick).toBe(true);
    const key = 'parts:#ff0000::';
    act(() => result.current.selectArea(head));
    act(() => result.current.setFailedHighlight(key));
    expect(result.current.highlightFailed).toBe(true);
    rerender({ activeTextureId: 'parts', correctArea: neck });
    expect(result.current.highlightFailed).toBe(false);
  });

  it('drops the selection on another texture and tells the host once', () => {
    const { result, rerender, onAreaSelect } = setup();
    act(() => result.current.selectArea(head));
    onAreaSelect.mockClear();
    rerender({ activeTextureId: 'other' });
    expect(result.current.highlight).toBeNull();
    expect(onAreaSelect.mock.calls).toEqual([[null]]);
  });

  it('keeps one selectArea for the life of the scene', () => {
    const { result, rerender } = setup();
    const first = result.current.selectArea;
    rerender({ activeTextureId: 'other' });
    expect(result.current.selectArea).toBe(first);
  });

  it('takes a later change of the selection for no switch of the texture', () => {
    const { result, rerender, onAreaSelect } = setup();
    rerender({ activeTextureId: 'other' });
    act(() => result.current.selectArea(head));
    onAreaSelect.mockClear();
    act(() => result.current.selectArea(neck));
    expect(onAreaSelect.mock.calls).toEqual([[neck, undefined]]);
  });

  it('no longer says of a click that hit no area after a switch of the texture', () => {
    const { result, rerender } = setup();
    act(() => result.current.selectArea(null, { modelId: 'a', textureId: 'parts', color: '#000', questionId: null }));
    rerender({ activeTextureId: 'other' });
    expect(result.current.unmatchedPick).toBe(false);
  });
});
