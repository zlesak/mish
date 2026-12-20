// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningCollector, LearningEvent } from '@mish/learning';

// The model detail's T2 hook (AN-7, R78, R81) against a fake collector: one model-view per view with counts only,
// area-select with the pick's UV. The collector itself is tested in @mish/learning.
const fake = vi.hoisted(() => ({
  collector: null as LearningCollector | null,
  pushed: [] as LearningEvent[],
  hooks: new Set<() => void>(),
  visible: [] as number[],
}));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => fake.collector }));

const { useModelLearning, MAX_VIEW_MS, MIN_VIEW_MS, WHEEL_GAP_MS } = await import('../../src/detail/useLearning');

beforeEach(() => {
  fake.pushed = [];
  fake.hooks.clear();
  fake.visible = [];
  fake.collector = {
    push: (e) => void fake.pushed.push(e),
    beforeFlush: (hook) => (fake.hooks.add(hook), () => fake.hooks.delete(hook)),
    timer: () => ({ take: () => fake.visible.shift() ?? 0, stop: () => undefined }),
    stop: () => undefined,
  };
});
afterEach(cleanup);

const canvas = document.createElement('canvas');
const pad = (area: string) => {
  const cell = document.createElement('span');
  cell.dataset['area'] = area;
  const button = document.createElement('button');
  cell.append(button);
  return button;
};
const ptr = (over: Partial<PointerEvent> = {}) =>
  ({ pointerId: 1, clientX: 100, clientY: 100, target: canvas, ...over }) as PointerEvent;
const key = (k: string, over: Partial<KeyboardEvent> = {}) =>
  ({ key: k, repeat: false, target: canvas, ...over }) as KeyboardEvent;

describe('useModelLearning – model-view with gesture counts (R78) and area picks with UV (R81)', () => {
  it('R78: one model-view on leaving, with visible time and only the counts of rotations, zooms and texture switches', () => {
    const view = renderHook(() => useModelLearning('m-1', true));
    const s = view.result.current.surface;
    act(() => {
      // Two drags (a press that moves past 5 px); a press without a move and one that jitters by 3 px are clicks.
      s.onPointerDownCapture(ptr());
      s.onPointerMoveCapture(ptr({ clientX: 103 }));
      s.onPointerMoveCapture(ptr({ clientX: 130 }));
      s.onPointerMoveCapture(ptr({ clientX: 160 }));
      s.onPointerUpCapture(ptr());
      s.onPointerDownCapture(ptr());
      s.onPointerMoveCapture(ptr({ clientY: 140 }));
      s.onPointerUpCapture(ptr());
      s.onPointerDownCapture(ptr());
      s.onPointerUpCapture(ptr());
      s.onPointerDownCapture(ptr());
      s.onPointerMoveCapture(ptr({ clientX: 103 }));
      s.onPointerUpCapture(ptr());
      // A burst of wheel events is one zoom, a pause starts another; a pinch is a zoom.
      s.onWheelCapture({ timeStamp: 1000, target: canvas });
      s.onWheelCapture({ timeStamp: 1100, target: canvas });
      s.onWheelCapture({ timeStamp: 1100 + WHEEL_GAP_MS + 1, target: canvas });
      s.onPointerDownCapture(ptr({ pointerId: 1 }));
      s.onPointerDownCapture(ptr({ pointerId: 2 }));
      s.onPointerMoveCapture(ptr({ pointerId: 2, clientX: 200 }));
      s.onPointerUpCapture(ptr({ pointerId: 2 }));
      s.onPointerUpCapture(ptr({ pointerId: 1 }));
      // The viewer's pad buttons and keys count the same; a held key (repeat) once, pan and other keys not at all.
      s.onPointerDownCapture(ptr({ target: pad('left') }));
      s.onPointerDownCapture(ptr({ target: pad('zoomIn') }));
      s.onPointerDownCapture(ptr({ target: pad('panUp') }));
      s.onKeyDownCapture(key('ArrowLeft'));
      s.onKeyDownCapture(key('ArrowLeft', { repeat: true }));
      s.onKeyDownCapture(key('ArrowUp', { shiftKey: true }));
      s.onKeyDownCapture(key('+'));
      s.onKeyDownCapture(key('r'));
      view.result.current.onTexture();
    });
    fake.visible.push(65_000);
    view.unmount();
    expect(fake.pushed).toEqual([{ kind: 'model-view', modelId: 'm-1', durationMs: 65_000, rot: 4, zoom: 5, tex: 1 }]);
  });

  it('rebase onto the viewer UI (#278): the cube and the pads by mouse or Enter/Space count; the scene’s comboboxes and panels not', () => {
    const view = renderHook(() => useModelLearning('m-1', true));
    const s = view.result.current.surface;
    const cubeFace = document.createElement('button');
    cubeFace.dataset['axis'] = '+x';
    const combobox = document.createElement('input');
    act(() => {
      s.onPointerDownCapture(ptr({ target: cubeFace })); // a view-cube face turns the model: rot
      s.onKeyDownCapture(key('Enter', { target: pad('right') })); // a pad button by keyboard: rot
      s.onKeyDownCapture(key(' ', { target: pad('zoomOut') })); // zoom
      s.onKeyDownCapture(key('Enter', { target: pad('reset') })); // reset, focus and pan do not count
      s.onKeyDownCapture(key('p')); // the canvas key of a preset view: rot
      // Inside the texture or area combobox and the appearance panel nothing is a model gesture.
      s.onKeyDownCapture(key('ArrowDown', { target: combobox }));
      s.onKeyDownCapture(key('+', { target: combobox }));
      s.onWheelCapture({ timeStamp: 5000, target: combobox });
      s.onPointerDownCapture(ptr({ target: combobox }));
      s.onPointerMoveCapture(ptr({ target: combobox, clientX: 300 }));
      s.onPointerUpCapture(ptr({ target: combobox }));
    });
    fake.visible.push(2_000);
    view.unmount();
    expect(fake.pushed).toEqual([{ kind: 'model-view', modelId: 'm-1', durationMs: 2_000, rot: 3, zoom: 1, tex: 0 }]);
  });

  it('#284: the edges and corners of the view cube (data-view, #290) turn the model too, by mouse or Enter/Space; #302: a stray data-arrow does not', () => {
    const view = renderHook(() => useModelLearning('m-1', true));
    const s = view.result.current.surface;
    const edge = document.createElement('button');
    edge.dataset['view'] = '+x+z';
    const arrow = document.createElement('button');
    arrow.dataset['arrow'] = 'up';
    act(() => {
      s.onPointerDownCapture(ptr({ target: edge }));
      s.onPointerUpCapture(ptr({ target: edge }));
      s.onPointerDownCapture(ptr({ target: arrow }));
      s.onPointerUpCapture(ptr({ target: arrow }));
      s.onKeyDownCapture(key('Enter', { target: arrow }));
      s.onKeyDownCapture(key(' ', { target: edge }));
    });
    fake.visible.push(2_000);
    view.unmount();
    expect(fake.pushed).toEqual([{ kind: 'model-view', modelId: 'm-1', durationMs: 2_000, rot: 2, zoom: 0, tex: 0 }]);
  });

  it('rebase (#278): the handlers run in the capture phase, so a press whose propagation the button stops is counted', () => {
    // React Aria's press (the viewer's pad buttons) stops the event at the button; a bubbling handler would miss it.
    function Probe() {
      const { surface } = useModelLearning('m-1', true);
      const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
      return (
        <div {...surface}>
          <span data-area="left">
            <button type="button" onPointerDown={stop} onKeyDown={stop}>
              left
            </button>
          </span>
        </div>
      );
    }
    const view = render(<Probe />);
    const button = view.getByRole('button', { name: 'left' });
    fireEvent.pointerDown(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fake.visible.push(2_000);
    view.unmount();
    expect(fake.pushed).toEqual([{ kind: 'model-view', modelId: 'm-1', durationMs: 2_000, rot: 2, zoom: 0, tex: 0 }]);
  });

  it('AN-046: when the page is hidden the view so far goes with the batch, counting starts again from 0', () => {
    const view = renderHook(() => useModelLearning('m-1', true));
    act(() => view.result.current.onTexture());
    fake.visible.push(10_000);
    for (const hook of fake.hooks) hook();
    fake.visible.push(4 * MAX_VIEW_MS);
    view.unmount();
    expect(fake.pushed).toEqual([
      { kind: 'model-view', modelId: 'm-1', durationMs: 10_000, rot: 0, zoom: 0, tex: 1 },
      { kind: 'model-view', modelId: 'm-1', durationMs: MAX_VIEW_MS, rot: 0, zoom: 0, tex: 0 },
    ]);
  });

  it('NIT-2: a view shorter than 1 s with no gesture (a quick pass) is not sent, as in chapters; with a gesture it is', () => {
    const quick = renderHook(() => useModelLearning('m-1', true));
    fake.visible.push(MIN_VIEW_MS - 1);
    quick.unmount();
    expect(fake.pushed).toEqual([]);
    const touched = renderHook(() => useModelLearning('m-1', true));
    act(() => touched.result.current.onTexture());
    fake.visible.push(500);
    touched.unmount();
    expect(fake.pushed).toEqual([{ kind: 'model-view', modelId: 'm-1', durationMs: 500, rot: 0, zoom: 0, tex: 1 }]);
  });

  it('R81: a click on the texture sends its UV and texture; a choice in the area list (no pick) or the main texture not', () => {
    const view = renderHook(() => useModelLearning('m-1', true));
    const area = { textureId: 'tex-areas', color: '#ff0000' };
    act(() => {
      view.result.current.onAreaSelect(area, {
        modelId: 'm-1',
        textureId: 'tex-areas',
        color: '#ff0000',
        questionId: null,
        uv: [0.3, 0.7],
      });
      view.result.current.onAreaSelect(area);
      view.result.current.onAreaSelect(null, {
        modelId: 'm-1',
        textureId: null,
        color: '#000000',
        questionId: null,
        uv: [0.1, 0.1],
      });
    });
    expect(fake.pushed).toEqual([
      { kind: 'area-select', modelId: 'm-1', textureId: 'tex-areas', uv: [0.3, 0.7], context: 'model' },
    ]);
  });

  it('nothing in the form preview (enabled false), without a model id, or without a collector (flag off, a teacher)', () => {
    for (const [id, enabled, collector] of [
      ['m-1', false, fake.collector],
      [null, true, fake.collector],
      ['m-1', true, null],
    ] as const) {
      fake.collector = collector;
      const view = renderHook(() => useModelLearning(id, enabled));
      act(() => {
        view.result.current.onTexture();
        view.result.current.onAreaSelect(null, {
          modelId: 'm-1',
          textureId: 't',
          color: '#000000',
          questionId: null,
          uv: [0, 0],
        });
      });
      fake.visible.push(5_000);
      view.unmount();
    }
    expect(fake.pushed).toEqual([]);
  });
});
