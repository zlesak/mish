/**
 * When the landing page's stage may load the viewer (#295). The viewer and `three` are far over the first-load budget of
 * `/` (docs/nfr.md), so the poster is all the first load has; the code is fetched only after the page has loaded, the
 * browser is idle and the stage is on screen, and never without WebGL 2 or on a connection the visitor wants light.
 */

/** The browser facts the gate reads; replaceable in tests. */
export interface StageEnvironment {
  hasWebGL2(): boolean;
  /** `Save-Data` or a 2G connection. */
  isSlowConnection(): boolean;
  loaded(): boolean;
  onLoad(callback: () => void): () => void;
  /**
   * The stage's poster picture is decoded and has been painted (decode, then two animation frames), so the viewer never
   * competes with the paint that is the page's largest contentful paint. A poster that cannot be decoded still lets the
   * stage go on: the live model is then the better picture. Without a picture (the drawing) one painted frame is waited for.
   */
  whenPosterReady(element: Element, callback: () => void): () => void;
  /** After the browser has had a quiet moment (requestIdleCallback, or a timer where it does not exist). */
  whenIdle(callback: () => void): () => void;
  /** Calls back while the element is on screen (or at once where IntersectionObserver is missing). */
  whenVisible(element: Element, callback: () => void): () => void;
}

type Connection = { saveData?: boolean; effectiveType?: string };

export const browserEnvironment: StageEnvironment = {
  hasWebGL2() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      if (!gl) return false;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return true;
    } catch {
      return false;
    }
  },
  isSlowConnection() {
    const connection = (navigator as Navigator & { connection?: Connection }).connection;
    return !!connection && (connection.saveData === true || /^(slow-2g|2g)$/.test(connection.effectiveType ?? ''));
  },
  loaded: () => document.readyState === 'complete',
  whenPosterReady(element, callback) {
    let cancelled = false;
    const painted = () => {
      if (cancelled) return;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!cancelled) callback();
        }),
      );
    };
    const image = element.querySelector('img');
    if (!image) painted();
    // eslint-disable-next-line mish/no-dropped-rejection -- a picture that cannot be decoded is as painted as it gets
    else void (image.decode?.() ?? Promise.resolve()).catch(() => undefined).then(painted);
    return () => {
      cancelled = true;
    };
  },
  onLoad(callback) {
    window.addEventListener('load', callback, { once: true });
    return () => window.removeEventListener('load', callback);
  },
  whenIdle(callback) {
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(callback, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(callback, 2000);
    return () => window.clearTimeout(id);
  },
  whenVisible(element, callback) {
    if (typeof IntersectionObserver === 'undefined') {
      callback();
      return () => undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        callback();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  },
};

/**
 * Performance marks of the gate, in the order the steps happen: the page loaded, the poster is decoded and painted, the
 * browser is idle, the stage is on screen, and the gate lets the stage load the viewer (`armed`, set just before). The
 * budget test checks their order and that no viewer or `three` request starts before `armed`, so an eager import cannot
 * hide behind the first-load measurement, and that `armed` comes after the page's load and largest paint.
 */
export const STAGE_MARKS = {
  load: 'mish:stage-load',
  poster: 'mish:stage-poster',
  idle: 'mish:stage-idle',
  visible: 'mish:stage-visible',
  armed: 'mish:stage-armed',
} as const;
export const STAGE_ARMED_MARK = STAGE_MARKS.armed;

/**
 * Calls `go` once, in this order: the page has loaded, the poster is decoded and painted, the browser is idle, the
 * browser has WebGL 2 (probed here, once, in the idle moment: creating a context is not free) and `element` is on
 * screen; never when the visitor asked for less data. Every step sets its {@link STAGE_MARKS} mark. `never` is called
 * when the gate will not open here (less data, no WebGL 2). Returns the cleanup.
 */
export function watchStage(
  element: Element,
  go: () => void,
  env: StageEnvironment = browserEnvironment,
  never: () => void = () => undefined,
): () => void {
  if (env.isSlowConnection()) {
    never();
    return () => undefined;
  }
  const cleanups: (() => void)[] = [];
  const mark = (name: string) => performance.mark(name);
  const visible = () => {
    mark(STAGE_MARKS.visible);
    mark(STAGE_MARKS.armed);
    go();
  };
  const idle = () => {
    mark(STAGE_MARKS.idle);
    if (env.hasWebGL2()) cleanups.push(env.whenVisible(element, visible));
    else never();
  };
  const poster = () => {
    mark(STAGE_MARKS.poster);
    cleanups.push(env.whenIdle(idle));
  };
  const afterLoad = () => {
    mark(STAGE_MARKS.load);
    cleanups.push(env.whenPosterReady(element, poster));
  };
  if (env.loaded()) afterLoad();
  else cleanups.push(env.onLoad(afterLoad));
  return () => cleanups.forEach((cleanup) => cleanup());
}
