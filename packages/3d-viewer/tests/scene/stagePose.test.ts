import { describe, expect, it } from 'vitest';
import { cameraPosition, easePose, MAX_PITCH, poseFor, type StageBounds } from '../../src/scene/stagePose';

const bounds: StageBounds = { min: [-1, -5, -1], max: [1, 5, 1] };

describe('stage pose (#611)', () => {
  it('looks at a share of the bounding box, closer for a larger size', () => {
    const near = poseFor({ size: 2, at: [0.5, 1, 0.5] }, bounds, 45);
    const far = poseFor({ size: 1 }, bounds, 45);
    expect(near.target).toEqual([0, 5, 0]);
    expect(far.target).toEqual([0, 0, 0]);
    expect(far.distance).toBeCloseTo(near.distance * 2, 6);
    expect([far.cx, far.cy, far.roll]).toEqual([0.5, 0.5, 0]);
  });

  it('an area: its anchor is the target and its normal the direction, unless the shot gives one', () => {
    const anchor = { point: [1, 2, 3] as const, normal: [1, 0, 0] as const };
    const along = poseFor({ size: 1, area: 'a' }, bounds, 45, anchor);
    expect(along.target).toEqual([1, 2, 3]);
    expect(along.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(poseFor({ size: 1, area: 'a', direction: [0, 0, -1] }, bounds, 45, anchor).yaw).toBeCloseTo(Math.PI, 6);
  });

  it('never looks straight down the axis', () => {
    expect(poseFor({ size: 1, direction: [0, -1, 0] }, bounds, 45).pitch).toBe(-MAX_PITCH);
  });

  it('turns the shorter way round and arrives', () => {
    const from = poseFor({ size: 1, direction: [-0.1, 0, -1] }, bounds, 45);
    const to = poseFor({ size: 1, direction: [0.1, 0, -1] }, bounds, 45);
    const half = easePose(from, to, 0.5);
    expect(Math.cos(half.pose.yaw)).toBeLessThan(-0.99);
    expect(half.remaining).toBeGreaterThan(0.1);
    expect(Math.sin(easePose(from, to, 1).pose.yaw)).toBeCloseTo(Math.sin(to.yaw), 6);
  });

  it('puts the camera at the distance along the direction', () => {
    const pose = poseFor({ size: 1, direction: [1, 0, 0] }, bounds, 45);
    const [x, y, z] = cameraPosition(pose);
    expect(x).toBeCloseTo(pose.distance, 6);
    expect([y, z].map((n) => Math.round(n * 1e6))).toEqual([0, 0]);
  });
});
