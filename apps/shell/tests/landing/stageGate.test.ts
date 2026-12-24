// @vitest-environment jsdom
// #295: the landing stage loads the viewer only after load + idle + visible, and never without WebGL 2 / on a light connection.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserEnvironment,
  STAGE_ARMED_MARK,
  STAGE_MARKS,
  watchStage,
  type StageEnvironment,
} from '../../src/landing/stageGate';

/** An environment whose three events are fired by the test, in any order. */
function fakeEnvironment(over: Partial<StageEnvironment> = {}) {
  const fire: Record<'load' | 'poster' | 'idle' | 'visible', (() => void) | undefined> = {
    load: undefined,
    poster: undefined,
    idle: undefined,
    visible: undefined,
  };
  const cancelled: string[] = [];
  const env: StageEnvironment = {
    hasWebGL2: () => true,
    isSlowConnection: () => false,
    loaded: () => false,
    onLoad: (callback) => {
      fire.load = callback;
      return () => cancelled.push('load');
    },
    whenPosterReady: (_element, callback) => {
      fire.poster = callback;
      return () => cancelled.push('poster');
    },
    whenIdle: (callback) => {
      fire.idle = callback;
      return () => cancelled.push('idle');
    },
    whenVisible: (_element, callback) => {
      fire.visible = callback;
      return () => cancelled.push('visible');
    },
    ...over,
  };
  return { env, fire, cancelled };
}
const element = document.createElement('div');

describe('landing stage gate (#295)', () => {
  it('says when it will never open: a light connection at once, no WebGL 2 when idle', () => {
    const never = vi.fn();
    const go = vi.fn();
    watchStage(element, go, fakeEnvironment({ isSlowConnection: () => true }).env, never);
    expect(never).toHaveBeenCalledTimes(1);
    const { env, fire } = fakeEnvironment({ hasWebGL2: () => false });
    watchStage(element, go, env, never);
    fire.load!();
    fire.poster!();
    fire.idle!();
    expect(never).toHaveBeenCalledTimes(2);
    expect(go).not.toHaveBeenCalled();
  });

  it('goes only after load, then the poster, then idle, then visible, in that order, leaving a mark at every step', () => {
    for (const name of Object.values(STAGE_MARKS)) performance.clearMarks(name);
    const { env, fire } = fakeEnvironment();
    const go = vi.fn();
    watchStage(element, go, env);
    expect(fire.poster).toBeUndefined();
    fire.load!();
    expect(fire.idle).toBeUndefined();
    fire.poster!();
    expect(fire.visible).toBeUndefined();
    expect(go).not.toHaveBeenCalled();
    fire.idle!();
    expect(go).not.toHaveBeenCalled();
    fire.visible!();
    expect(go).toHaveBeenCalledTimes(1);
    const times = Object.values(STAGE_MARKS).map((name) => performance.getEntriesByName(name)[0]?.startTime);
    expect(times.every((time) => time !== undefined)).toBe(true);
    expect(times).toEqual([...(times as number[])].sort((a, b) => a - b));
  });

  it('a page that has already loaded waits for the poster straight away', () => {
    const { env, fire } = fakeEnvironment({ loaded: () => true });
    const go = vi.fn();
    watchStage(element, go, env);
    expect(fire.load).toBeUndefined();
    expect(fire.idle).toBeUndefined();
    fire.poster!();
    fire.idle!();
    fire.visible!();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('never without WebGL 2 (the viewer code is not fetched for nothing), and the probe waits for the idle moment', () => {
    performance.clearMarks(STAGE_ARMED_MARK);
    const probe = vi.fn(() => false);
    const { env, fire } = fakeEnvironment({ hasWebGL2: probe });
    const go = vi.fn();
    watchStage(element, go, env);
    fire.load!();
    fire.poster!();
    expect(probe).not.toHaveBeenCalled();
    fire.idle!();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(fire.visible).toBeUndefined();
    expect(go).not.toHaveBeenCalled();
    expect(performance.getEntriesByName(STAGE_ARMED_MARK)).toHaveLength(0);
  });

  it('sets the armed mark exactly when it goes, after the visibility step and not before', () => {
    performance.clearMarks(STAGE_ARMED_MARK);
    const { env, fire } = fakeEnvironment();
    const go = vi.fn(() => expect(performance.getEntriesByName(STAGE_ARMED_MARK)).toHaveLength(1));
    watchStage(element, go, env);
    fire.load!();
    fire.poster!();
    fire.idle!();
    expect(performance.getEntriesByName(STAGE_ARMED_MARK)).toHaveLength(0);
    fire.visible!();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('never on a slow or data-saving connection', () => {
    const { env, fire } = fakeEnvironment({ isSlowConnection: () => true });
    const go = vi.fn();
    watchStage(element, go, env);
    expect([fire.load, fire.idle, fire.visible]).toEqual([undefined, undefined, undefined]);
    expect(go).not.toHaveBeenCalled();
  });

  it('leaving the page cancels the pending steps and nothing goes afterwards', () => {
    const { env, fire, cancelled } = fakeEnvironment();
    const go = vi.fn();
    const stop = watchStage(element, go, env);
    fire.load!();
    fire.poster!();
    fire.idle!();
    stop();
    expect(cancelled.sort()).toEqual(['idle', 'load', 'poster', 'visible']);
  });
});

describe('poster step of the gate (#295)', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Animation frames that run only when the test says. */
  function frames() {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queue.push(callback));
    return () => queue.splice(0).forEach((callback) => callback(0));
  }
  const stage = (decode?: () => Promise<void>) => {
    const root = document.createElement('div');
    const image = document.createElement('img');
    if (decode) image.decode = decode;
    root.append(image);
    return root;
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('waits for the picture to be decoded and then for two painted frames', async () => {
    const step = frames();
    const callback = vi.fn();
    let decoded!: () => void;
    browserEnvironment.whenPosterReady(
      stage(() => new Promise<void>((resolve) => (decoded = resolve))),
      callback,
    );
    await flush();
    step();
    expect(callback).not.toHaveBeenCalled();
    decoded();
    await flush();
    step(); // frame 1
    expect(callback).not.toHaveBeenCalled();
    step(); // frame 2
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('a picture that cannot be decoded still lets the stage go on (the live model is then the better picture)', async () => {
    const step = frames();
    const callback = vi.fn();
    browserEnvironment.whenPosterReady(
      stage(() => Promise.reject(new DOMException('bad', 'EncodingError'))),
      callback,
    );
    await flush();
    step();
    step();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('without a picture (the drawing) it waits for the painted frames only', () => {
    const step = frames();
    const callback = vi.fn();
    browserEnvironment.whenPosterReady(document.createElement('div'), callback);
    step();
    step();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('leaving the page before the picture is ready calls nothing', async () => {
    const step = frames();
    const callback = vi.fn();
    let decoded!: () => void;
    const stop = browserEnvironment.whenPosterReady(
      stage(() => new Promise<void>((resolve) => (decoded = resolve))),
      callback,
    );
    stop();
    decoded();
    await flush();
    step();
    step();
    expect(callback).not.toHaveBeenCalled();
  });
});
