import { renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ViewerController } from '../../src/scene/ViewerController';
import type { HighlightRequest } from '../../src/react/useAreaSelection';
import { useViewerHandle } from '../../src/react/useViewerHandle';
import type { ModelViewerHandle } from '../../src/react/viewerProps';

const head = { textureId: 'parts', color: '#ff0000', label: 'Hlavice' };

function setup(controller: Partial<ViewerController> | null = null, highlight: typeof head | null = null) {
  const ref = createRef<ModelViewerHandle>();
  const selectArea = vi.fn();
  const pendingRef: { current: HighlightRequest | null } = { current: null };
  const hook = renderHook(
    ({ activeModelId }) =>
      useViewerHandle(
        ref,
        { activeModelId, areas: [head], areaLabels: 'names', highlight },
        { selectArea, pendingRef },
        controller as ViewerController | null,
      ),
    { initialProps: { activeModelId: 'a' } },
  );
  return { ...hook, handle: () => ref.current!, selectArea, pendingRef };
}

describe('useViewerHandle', () => {
  it('highlights a known area of the active model', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { handle, selectArea } = setup();
    expect(handle().highlightArea('a', 'parts', '#ff0000')).toBe(true);
    expect(handle().highlightArea('a', 'parts', '#123456')).toBe(false);
    expect(selectArea.mock.calls).toEqual([[head]]);
    warn.mockRestore();
  });

  it('#1001: the area already chosen brings the camera back to it; another one is left to the choice', () => {
    const focusSelectedArea = vi.fn(() => Promise.resolve(true));
    setup({ focusSelectedArea }).handle().highlightArea('a', 'parts', '#ff0000');
    expect(focusSelectedArea).not.toHaveBeenCalled();
    setup({ focusSelectedArea }, head).handle().highlightArea('a', 'parts', '#ff0000');
    expect(focusSelectedArea).toHaveBeenCalledTimes(1);
  });

  it('keeps a highlight of another model until that one is active', () => {
    const { handle, selectArea, rerender, pendingRef } = setup();
    expect(handle().highlightArea('b', 'parts', '#ff0000')).toBe(false);
    expect(selectArea).not.toHaveBeenCalled();
    rerender({ activeModelId: 'b' });
    expect(selectArea.mock.calls).toEqual([[head]]);
    expect(pendingRef.current).toBeNull();
  });

  it('asks the controller, and answers without one', async () => {
    const without = setup().handle();
    await expect(without.focusSelectedArea!()).resolves.toBe(false);
    await expect(without.takePicture!()).resolves.toEqual({ error: 'no-model' });
    const viewDefault = vi.fn(() => Promise.resolve());
    const { handle, selectArea } = setup({ viewDefault });
    handle().showWholeModel!();
    expect(selectArea).toHaveBeenCalledWith(null);
    expect(viewDefault).toHaveBeenCalled();
  });
});
