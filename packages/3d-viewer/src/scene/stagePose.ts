// The camera of the landing page's stage (#611): pure math, no `three`, so it is tested on its own.

export type Vec3 = readonly [number, number, number];

/** What the stage should show, in terms of the model; the stage flies there. */
export interface StageShot {
  /** The area looked at: its anchor is the target, its normal the direction (unless given). */
  area?: string | undefined;
  /** From the target towards the camera, model space. */
  direction?: Vec3 | undefined;
  /** The target as fractions of the model's bounding box (without `area`; default its middle). */
  at?: Vec3 | undefined;
  /** The model's largest dimension as a multiple of the canvas height (more = closer). */
  size: number;
  /** Turn of the picture, radians, counter-clockwise. */
  roll?: number | undefined;
  /** Where the target lands on the canvas, fractions of its width and height (default the middle). */
  center?: readonly [number, number] | undefined;
  /** A slow swing around the vertical axis (never with reduced motion). */
  sway?: boolean | undefined;
}

export interface StageBounds {
  min: Vec3;
  max: Vec3;
}

export interface StagePose {
  yaw: number;
  pitch: number;
  roll: number;
  target: [number, number, number];
  distance: number;
  cx: number;
  cy: number;
}

/** The camera never looks straight along the vertical axis (`lookAt` would flip). */
export const MAX_PITCH = 1.35;
const clampPitch = (pitch: number) => Math.min(MAX_PITCH, Math.max(-MAX_PITCH, pitch));

export function poseFor(
  shot: StageShot,
  bounds: StageBounds,
  fovDegrees: number,
  anchor?: { point: Vec3; normal: Vec3 },
): StagePose {
  const [x, y, z] = shot.direction ?? anchor?.normal ?? [0, 0, 1];
  const extent = Math.max(...[0, 1, 2].map((i) => bounds.max[i]! - bounds.min[i]!)) || 1;
  const at = shot.at ?? [0.5, 0.5, 0.5];
  const target = anchor
    ? [...anchor.point]
    : [0, 1, 2].map((i) => bounds.min[i]! + at[i]! * (bounds.max[i]! - bounds.min[i]!));
  return {
    yaw: Math.atan2(x, z),
    // A normal pointing steeply up or down is followed only partly: the bone stays readable.
    pitch: clampPitch(Math.atan2(y, Math.hypot(x, z)) * (shot.direction ? 1 : 0.7)),
    roll: shot.roll ?? 0,
    target: target as [number, number, number],
    distance: extent / (2 * shot.size * Math.tan((fovDegrees * Math.PI) / 360)),
    cx: shot.center?.[0] ?? 0.5,
    cy: shot.center?.[1] ?? 0.5,
  };
}

/** `current` moved the share `k` of the way to `goal`, the yaw the shorter way round; and how far it still is. */
export function easePose(current: StagePose, goal: StagePose, k: number): { pose: StagePose; remaining: number } {
  const turn = Math.atan2(Math.sin(goal.yaw - current.yaw), Math.cos(goal.yaw - current.yaw));
  let remaining = Math.abs(turn);
  const ease = (from: number, to: number) => {
    remaining = Math.max(remaining, Math.abs(to - from));
    return from + (to - from) * k;
  };
  const pose: StagePose = {
    yaw: current.yaw + turn * k,
    pitch: ease(current.pitch, goal.pitch),
    roll: ease(current.roll, goal.roll),
    target: [0, 1, 2].map((i) => ease(current.target[i]!, goal.target[i]!)) as StagePose['target'],
    distance: ease(current.distance, goal.distance),
    cx: ease(current.cx, goal.cx),
    cy: ease(current.cy, goal.cy),
  };
  return { pose, remaining };
}

/** Camera position of a pose with the visitor's own turn (`dyaw`, `dpitch`) on top. */
export function cameraPosition(pose: StagePose, dyaw = 0, dpitch = 0): [number, number, number] {
  const yaw = pose.yaw + dyaw;
  const pitch = clampPitch(pose.pitch + dpitch);
  const flat = Math.cos(pitch) * pose.distance;
  return [
    pose.target[0] + Math.sin(yaw) * flat,
    pose.target[1] + Math.sin(pitch) * pose.distance,
    pose.target[2] + Math.cos(yaw) * flat,
  ];
}
