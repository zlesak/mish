// #611: the labels of the stage never lie over each other, over a control or over the edge.
import { describe, expect, it } from 'vitest';
import { placeLabels, type Box } from '../../src/landing/labelLayout';

const box = (left: number, top: number): Box => ({ left, top, right: left + 100, bottom: top + 20 });
const stage: Box = { left: 0, top: 0, right: 400, bottom: 300 };

describe('placeLabels', () => {
  it('takes the first free place, in the order of importance; what fits nowhere is not shown', () => {
    expect(placeLabels([[box(10, 10)], [box(50, 15), box(200, 15)], [box(20, 12)]], stage, [])).toEqual([0, 1, null]);
  });

  it('keeps inside the edge and off what covers the stage', () => {
    const card: Box = { left: 0, top: 0, right: 150, bottom: 300 };
    expect(placeLabels([[box(350, 10), box(250, 10)], [box(100, 100)]], stage, [card])).toEqual([1, null]);
  });

  it('labels that only touch are both shown', () => {
    expect(placeLabels([[box(0, 0)], [box(100, 0)], [box(0, 20)]], stage, [])).toEqual([0, 0, 0]);
  });

  it('never lies over the point of another label, whose letter it would seem to name', () => {
    const points = [box(0, 0), { left: 150, top: 10, right: 160, bottom: 20 }];
    expect(placeLabels([[box(100, 0), box(200, 0)], [box(0, 100)]], stage, [], points)).toEqual([1, 0]);
  });
});
