// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { measureRailRoom, railHoldsBoth, stageIsWide } from '../../src/react/railRoom';

// #668: the rail ends above the camera panel and the row of the selection, the row stays clear of the camera panel.

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

type Box = [left: number, top: number, width: number, height: number];

function scene(boxes: { stage: Box; rail: Box; panel: Box; row: Box; empty?: boolean }) {
  document.body.innerHTML = `<div id="stage" data-tip-bounds><div id="rail" style="position: relative"></div>
    <div id="panel" data-camera-panel></div><div id="row" data-selection-row ${boxes.empty ? 'data-empty' : ''}></div></div>`;
  const of = (id: string) => document.getElementById(id)!;
  for (const [id, box] of Object.entries(boxes)) {
    if (id !== 'empty') of(id).getBoundingClientRect = () => new DOMRect(...(box as Box));
  }
  return { rail: of('rail'), row: of('row'), stage: of('stage') };
}

describe('measureRailRoom', () => {
  it('keeps the row beside the camera panel, and ends the rail above the row under it', () => {
    const { rail, row } = scene({
      stage: [0, 0, 600, 500],
      rail: [8, 8, 300, 484],
      panel: [520, 300, 72, 192],
      row: [200, 440, 300, 52],
    });
    measureRailRoom(rail);
    expect(row.style.getPropertyValue('--row-end')).toBe('80px');
    expect(row.style.getPropertyValue('--row-bottom')).toBe('0px');
    expect(rail.style.getPropertyValue('--rail-room')).toBe('424px');
  });

  it('puts the row above the camera panel where the stage is too narrow beside it', () => {
    const { rail, row } = scene({
      stage: [0, 0, 320, 500],
      rail: [8, 8, 300, 484],
      panel: [240, 300, 72, 192],
      row: [8, 240, 300, 52],
    });
    measureRailRoom(rail);
    expect(row.style.getPropertyValue('--row-end')).toBe('0px');
    expect(row.style.getPropertyValue('--row-bottom')).toBe('200px');
    expect(rail.style.getPropertyValue('--rail-room')).toBe('224px');
  });

  it('an empty row takes no room', () => {
    const { rail } = scene({
      stage: [0, 0, 900, 500],
      rail: [8, 8, 300, 484],
      panel: [820, 300, 72, 192],
      row: [8, 440, 1, 1],
      empty: true,
    });
    measureRailRoom(rail);
    expect(rail.style.getPropertyValue('--rail-room')).toBe('');
  });
});

describe('the room for both panels and the width of the stage', () => {
  it('count in rem, so larger text needs more', () => {
    const { rail, stage } = scene({
      stage: [0, 0, 900, 700],
      rail: [0, 0, 300, 600],
      panel: [0, 0, 0, 0],
      row: [0, 0, 0, 0],
    });
    vi.spyOn(stage, 'clientWidth', 'get').mockReturnValue(900);
    expect(railHoldsBoth(rail)).toBe(true);
    expect(stageIsWide(stage)).toBe(true);
    document.documentElement.style.fontSize = '32px';
    expect(railHoldsBoth(rail)).toBe(false);
    expect(stageIsWide(stage)).toBe(false);
    document.documentElement.style.fontSize = '';
  });

  it('a hidden stage has no width to judge', () => {
    const { stage } = scene({ stage: [0, 0, 0, 0], rail: [0, 0, 0, 0], panel: [0, 0, 0, 0], row: [0, 0, 0, 0] });
    expect(stageIsWide(stage)).toBeNull();
  });
});
