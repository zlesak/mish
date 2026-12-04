import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAMERA_POSITION,
  DEFAULT_TARGET,
  PRESET_DIRECTIONS,
  VIEW_PRESETS,
  viewDirection,
  type ViewPreset,
} from '../scene/CameraActions';
import {
  CUBE_DIRECTIONS,
  CUBE_FACES,
  CUBE_VIEWS,
  cellsOf,
  composeLatin,
  currentView,
  cubeLabel,
  cubeMatrix,
  cubeNavigation,
  cubeTransform,
  DEFAULT_CAMERA_TURN,
  faceTransform,
  stepView,
  termsOf,
  viewText,
  viewTurn,
  viewTurnAlong,
  type ViewOrientation,
} from './cubeGeometry';

// VUI: the view cube is CSS 3D. Its transform turns the model's axes the way the camera sees them; each face lies on
// its axis. Checked here with the matrices themselves (jsdom draws nothing): the face of the axis the camera looks
// from points at the viewer, and its text is upright – the screen's right and down are the face's right and down.

type Vec = [number, number, number];

/** The camera's orientation as OrbitControls leaves it: at `direction` from the target, looking at it, up +y. */
function cameraFrom(direction: readonly number[]): [number, number, number, number] {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(direction[0]!, direction[1]!, direction[2]!).normalize().multiplyScalar(5);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.toArray() as [number, number, number, number];
}

/** Rows of the 3 × 3 rotation in a matrix3d() list (column-major). */
const apply = (m: readonly number[], v: Vec): Vec => [
  m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
  m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
  m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];

const close = (a: Vec, b: Vec, digits = 1) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));

describe('VUI view cube geometry', () => {
  it('has one face per preset view, in the order of VIEW_PRESETS, labelled by axis', () => {
    expect(CUBE_FACES.map((f) => f.preset)).toEqual([...VIEW_PRESETS]);
    expect(CUBE_FACES.map((f) => f.text)).toEqual(['+X', '−X', '+Y', '−Y', '+Z', '−Z']);
  });

  it('every face basis is a proper rotation (right × down = outward normal), so no face text is mirrored', () => {
    for (const face of CUBE_FACES) {
      const right = new THREE.Vector3(...face.right);
      const down = new THREE.Vector3(...face.down);
      expect(
        right
          .clone()
          .cross(down)
          .toArray()
          .map((n) => n + 0),
      ).toEqual([...face.normal]);
    }
  });

  it.each(VIEW_PRESETS)(
    'seen from %s (the preset view), that face points at the viewer with upright text',
    (preset) => {
      const m = cubeMatrix(cameraFrom(PRESET_DIRECTIONS[preset]));
      const face = CUBE_FACES.find((f) => f.preset === preset)!;
      // CSS axes: x right, y down, z towards the viewer.
      close(apply(m, [...face.normal] as Vec), [0, 0, 1]);
      close(apply(m, [...face.right] as Vec), [1, 0, 0]);
      close(apply(m, [...face.down] as Vec), [0, 1, 0]);
    },
  );

  it('the +Y face is the top of the cube in the default view (the model’s up is the screen’s up)', () => {
    const m = cubeMatrix(DEFAULT_CAMERA_TURN);
    const up = CUBE_FACES.find((f) => f.preset === '+y')!;
    // Screen up is CSS −y.
    expect(apply(m, [...up.normal] as Vec)[1]).toBeLessThan(-0.5);
    // DEFAULT_CAMERA_TURN is the camera of a new scene (SceneSetup: DEFAULT_CAMERA_POSITION looking at DEFAULT_TARGET).
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(...DEFAULT_CAMERA_POSITION);
    camera.lookAt(...DEFAULT_TARGET);
    DEFAULT_CAMERA_TURN.forEach((x, i) => expect(x).toBeCloseTo(camera.quaternion.toArray()[i]!, 9));
  });

  it('writes CSS transforms: matrix3d of the turn, and each face turned onto its axis, then moved out by half the cube', () => {
    expect(cubeTransform([0, 0, 0, 1])).toBe('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)');
    // Seen from +Z with the camera's y flipped into CSS's y: the identity, never −0.
    expect(cubeTransform(cameraFrom([0, 0, 1]))).not.toContain('-0,');
    const plusX = CUBE_FACES.find((f) => f.preset === '+x')!;
    expect(faceTransform(plusX)).toBe(
      'matrix3d(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1) translateZ(var(--cube-half))',
    );
  });
});

// #280: looking straight at a face, the other faces are hidden behind it. The cube's arrows and the edges of the face
// in front go to the neighbouring faces: the one whose side of the cube lies in that direction on the screen.
describe('#280 neighbours of the view (cubeNavigation)', () => {
  type Neighbours = Record<'left' | 'right' | 'up' | 'down', ViewPreset>;
  // What a person sees: from +Z (the front of a model facing +z) +X is on the right and +Y on top; from above (+Y,
  // the +z side at the top of the screen, CameraActions PRESET_DIRECTIONS) +X is on the left.
  const NEIGHBOURS: Record<ViewPreset, Neighbours> = {
    '+z': { left: '-x', right: '+x', up: '+y', down: '-y' },
    '-z': { left: '+x', right: '-x', up: '+y', down: '-y' },
    '+x': { left: '+z', right: '-z', up: '+y', down: '-y' },
    '-x': { left: '-z', right: '+z', up: '+y', down: '-y' },
    '+y': { left: '+x', right: '-x', up: '+z', down: '-z' },
    '-y': { left: '-x', right: '+x', up: '+z', down: '-z' },
  };

  it.each(VIEW_PRESETS)('#280 seen from %s: that face is in front, face-on, with its four neighbours', (preset) => {
    const nav = cubeNavigation(cameraFrom(PRESET_DIRECTIONS[preset]));
    expect(nav.front).toBe(preset);
    expect(nav.faceOn).toBe(true);
    const { left, right, up, down } = nav;
    expect({ left, right, up, down }).toEqual(NEIGHBOURS[preset]);
    // The same thing the cube draws: the face beyond the right edge is the one whose normal is this face's right.
    const face = CUBE_FACES.find((f) => f.preset === preset)!;
    expect(CUBE_FACES.find((f) => f.preset === right)!.normal).toEqual(face.right);
    expect(CUBE_FACES.find((f) => f.preset === down)!.normal).toEqual(face.down);
  });

  // DEVCR M1: over the poles. A step up or down from a side face arrives with that face on the side of the screen it
  // left by, so the opposite arrow goes back and the same arrow goes on to the face behind.
  const OPPOSITE: Record<string, ViewPreset> = { '+z': '-z', '-z': '+z', '+x': '-x', '-x': '+x' };
  it.each(['+z', '-z', '+x', '-x'] as ViewPreset[])(
    '#280 from %s: up then down, and down then up, return to it; twice the same way reaches the opposite face',
    (side) => {
      const start = cubeNavigation(viewTurn(side));
      const above = cubeNavigation(viewTurn(start.up, side));
      expect(above).toMatchObject({ front: '+y', faceOn: true, down: side, up: OPPOSITE[side] });
      const below = cubeNavigation(viewTurn(start.down, side));
      expect(below).toMatchObject({ front: '-y', faceOn: true, up: side, down: OPPOSITE[side] });
      // A pure pitch: what was to the left and right of the side face still is.
      for (const pole of [above, below]) {
        expect(pole.left).toBe(start.left);
        expect(pole.right).toBe(start.right);
      }
    },
  );

  it('#280 viewTurn is the orientation the camera arrives with: the scene’s own direction, up +y', () => {
    for (const preset of VIEW_PRESETS) {
      const same = (a: readonly number[], b: readonly number[]) =>
        expect(Math.abs(a.reduce((sum, n, i) => sum + n * b[i]!, 0))).toBeCloseTo(1, 12);
      same(viewTurn(preset), cameraFrom(viewDirection(preset)));
      same(viewTurn(preset, '+x'), cameraFrom(viewDirection(preset, '+x')));
    }
    // The face click keeps the fixed top view (+z side at the top of the screen).
    expect(cubeNavigation(viewTurn('+y'))).toMatchObject({ up: '+z', down: '-z', left: '+x', right: '-x' });
  });

  it('#280 an oblique view steps from its nearest face (the default 3/4 view: from +Z), and is not face-on', () => {
    const nav = cubeNavigation(DEFAULT_CAMERA_TURN);
    expect(nav).toEqual({ front: '+z', faceOn: false, ...NEIGHBOURS['+z'] });
    // Past 45° the nearest face is the next one.
    expect(cubeNavigation(cameraFrom([-1, 0, 0.9])).front).toBe('-x');
    expect(cubeNavigation(cameraFrom([0.2, 1, 0.3])).front).toBe('+y');
  });

  it('#280 face-on holds for one keyboard turn (7.5°) and ends with the second; a face turned in its plane is not face-on', () => {
    const yaw = (degrees: number) => {
      const a = THREE.MathUtils.degToRad(degrees);
      return cameraFrom([Math.sin(a), 0, Math.cos(a)]);
    };
    expect(cubeNavigation(yaw(7.5)).faceOn).toBe(true);
    expect(cubeNavigation(yaw(15)).faceOn).toBe(false);
    // The same upwards (↑ pressed once, twice): the sides stay level with the screen, the face tilts away.
    const pitch = (degrees: number) => {
      const a = THREE.MathUtils.degToRad(degrees);
      return cameraFrom([0, Math.sin(a), Math.cos(a)]);
    };
    expect(cubeNavigation(pitch(7.5)).faceOn).toBe(true);
    expect(cubeNavigation(pitch(15)).faceOn).toBe(false);
    // From above, turned 45° around the pole: +Y fills the view, but as a diamond – its edges are not left/right/up/down.
    const diamond = cubeNavigation(cameraFrom([0.007, 1, -0.007]));
    expect(diamond.front).toBe('+y');
    expect(diamond.faceOn).toBe(false);
  });

  it('#280 from any view the four directions are four different faces, none the front or its opposite', () => {
    const axis = (preset: ViewPreset) => preset[1];
    for (let i = 0; i < 200; i++) {
      // Deterministic spread of directions over the sphere (golden-angle spiral), poles excluded as in the orbit.
      const y = 0.98 - (1.96 * i) / 199;
      const a = i * 2.399963;
      const r = Math.sqrt(1 - y * y);
      const nav = cubeNavigation(cameraFrom([r * Math.cos(a), y, r * Math.sin(a)]));
      const targets = CUBE_DIRECTIONS.map((direction) => nav[direction]);
      expect(new Set(targets).size).toBe(4);
      expect(targets.map(axis)).not.toContain(axis(nav.front));
      expect(axis(nav.left)).toBe(axis(nav.right));
      expect(axis(nav.up)).toBe(axis(nav.down));
    }
  });
});

// #287: no squashed text on the cube. Only the face that looks at the camera (at most 41° off) shows its label, and the
// label is turned in the face's plane so it reads level on the screen – also on the top and bottom faces, whatever way
// the camera arrived there.
describe('#287 readable face labels (cubeLabel)', () => {
  /** The label's own right, on the screen (CSS x right, y down), turned by `degrees` in its face's plane. */
  const labelRight = (turn: readonly [number, number, number, number], preset: ViewPreset, degrees: number) => {
    const face = CUBE_FACES.find((f) => f.preset === preset)!;
    const m = cubeMatrix(turn);
    const a = THREE.MathUtils.degToRad(degrees);
    const right = face.right.map((r, i) => Math.cos(a) * r + Math.sin(a) * face.down[i]!) as Vec;
    return apply(m, right);
  };

  it.each(VIEW_PRESETS)('seen from %s, only that face is labelled, upright (no turn)', (preset) => {
    const label = cubeLabel(cameraFrom(PRESET_DIRECTIONS[preset]));
    expect(label?.preset).toBe(preset);
    expect(label!.degrees).toBeCloseTo(0, 3);
  });

  it('the default 3/4 view labels +Z only (the steep +Y top and the −X side stay blank)', () => {
    expect(cubeLabel(DEFAULT_CAMERA_TURN)?.preset).toBe('+z');
  });

  it('between two faces (45°) neither is labelled: each would be squashed to 71 %', () => {
    expect(cubeLabel(cameraFrom([1, 0, 1]))).toBeNull();
    expect(cubeLabel(cameraFrom([0, 1, 1]))).toBeNull();
  });

  it('over the top and back the top and bottom labels are turned level, not upside down or sideways', () => {
    for (const side of ['+z', '-z', '+x', '-x'] as ViewPreset[]) {
      for (const pole of ['+y', '-y'] as ViewPreset[]) {
        const turn = viewTurn(pole, side);
        const label = cubeLabel(turn)!;
        expect(label.preset).toBe(pole);
        const [x, y] = labelRight(turn, pole, label.degrees);
        expect(y).toBeCloseTo(0, 4);
        expect(x).toBeGreaterThan(0.99);
      }
    }
  });

  it('from any view the shown label reads left to right along the screen, and faces the camera by 0.75 at least', () => {
    let shown = 0;
    for (let i = 0; i < 200; i++) {
      const y = 0.98 - (1.96 * i) / 199;
      const a = i * 2.399963;
      const r = Math.sqrt(1 - y * y);
      const turn = cameraFrom([r * Math.cos(a), y, r * Math.sin(a)]);
      const label = cubeLabel(turn);
      if (!label) continue;
      shown++;
      const face = CUBE_FACES.find((f) => f.preset === label.preset)!;
      expect(apply(cubeMatrix(turn), [...face.normal] as Vec)[2]).toBeGreaterThanOrEqual(0.75);
      const [x, yy] = labelRight(turn, label.preset, label.degrees);
      expect(yy).toBeCloseTo(0, 4);
      expect(x).toBeGreaterThan(0);
      expect(label.degrees).toBeGreaterThan(-180);
      expect(label.degrees).toBeLessThanOrEqual(180);
    }
    // Most views have a face that looks at the camera.
    expect(shown).toBeGreaterThan(100);
  });
});

// #290: all 26 views of the cube – 6 faces, 12 edges, 8 corners – named by axes, and by Latin directions with an
// orientation (the model's front and up axis, #296).
describe('#290 the 26 views', () => {
  it('has 6 faces, 12 edges and 8 corners, each once, faces first in the order of VIEW_PRESETS', () => {
    expect(CUBE_VIEWS).toHaveLength(26);
    expect(new Set(CUBE_VIEWS.map((v) => v.id)).size).toBe(26);
    expect(CUBE_VIEWS.slice(0, 6).map((v) => v.id)).toEqual([...VIEW_PRESETS]);
    const kinds = (kind: string) => CUBE_VIEWS.filter((v) => v.kind === kind).length;
    expect([kinds('face'), kinds('edge'), kinds('corner')]).toEqual([6, 12, 8]);
    // Faces first, then edges, then corners (the DOM and so the screen reader order).
    expect(CUBE_VIEWS.map((v) => v.kind)).toEqual([
      ...Array<string>(6).fill('face'),
      ...Array<string>(12).fill('edge'),
      ...Array<string>(8).fill('corner'),
    ]);
  });

  it('ids and axis texts: the signed axes in the order x, y, z (U+2212 for minus)', () => {
    const byId = (id: string) => CUBE_VIEWS.find((v) => v.id === id)!;
    expect(byId('+x+z').vector).toEqual([1, 0, 1]);
    expect(byId('-x+y-z').vector).toEqual([-1, 1, -1]);
    expect(viewText(byId('+x').vector)).toBe('+X');
    expect(viewText(byId('+x+z').vector)).toBe('+X +Z');
    expect(viewText(byId('-x+y-z').vector)).toBe('\u2212X +Y \u2212Z');
  });

  it('every view has a vector of its own and is found again from the camera looking along it', () => {
    for (const view of CUBE_VIEWS) {
      expect(currentView(cameraFrom(view.vector))).toBe(view.id);
      expect(currentView(viewTurnAlong(view.vector))).toBe(view.id);
    }
    // The pole views are a hair off the pole; still that view.
    expect(currentView(viewTurn('+y'))).toBe('+y');
    expect(currentView(viewTurn('-y', '+x'))).toBe('-y');
  });

  it('between the views (the default 3/4 view, a keyboard turn of 7.5°) none is current', () => {
    expect(currentView(DEFAULT_CAMERA_TURN)).toBeNull();
    expect(currentView(cameraFrom([Math.sin(0.131), 0, Math.cos(0.131)]))).toBeNull();
    expect(currentView(cameraFrom([Math.sin(0.05), 0, Math.cos(0.05)]))).toBe('+z');
  });

  it('viewTurnAlong is the orientation the camera arrives with: at the direction, up +y', () => {
    const q = viewTurnAlong([1, 0, 1]);
    const expected = cameraFrom([1, 0, 1]);
    q.forEach((x, i) => expect(x).toBeCloseTo(expected[i]!, 9));
  });

  it('every view can be pressed from some visible face: its cells lie on each face it touches, 8 around each face', () => {
    let cells = 0;
    for (const face of CUBE_FACES) {
      const mine = cellsOf(face);
      expect(mine).toHaveLength(8);
      // Each cell is a distinct position around the face's centre.
      expect(new Set(mine.map((c) => `${c.column},${c.row}`)).size).toBe(8);
      expect(mine.some((c) => c.column === 0 && c.row === 0)).toBe(false);
      cells += mine.length;
    }
    expect(cells).toBe(48);
    // An edge sits on its two faces, a corner on its three; exactly one of them is the canonical one with the button.
    for (const view of CUBE_VIEWS) {
      const on = CUBE_FACES.filter((f) => cellsOf(f).some((c) => c.view === view.id));
      expect(on).toHaveLength(view.kind === 'edge' ? 2 : view.kind === 'corner' ? 3 : 0);
      const canonical = CUBE_FACES.filter((f) => cellsOf(f).some((c) => c.view === view.id && c.canonical));
      expect(canonical).toHaveLength(view.kind === 'face' ? 0 : 1);
    }
  });

  it('the focusable button of an edge or corner is on the first face in cube order that it touches', () => {
    const canonicalFace = (id: string) =>
      CUBE_FACES.find((f) => cellsOf(f).some((c) => c.view === id && c.canonical))!.preset;
    // Cube order: +x, -x, +y, -y, +z, -z.
    expect(canonicalFace('+x+z')).toBe('+x');
    expect(canonicalFace('-x+z')).toBe('-x');
    expect(canonicalFace('+y+z')).toBe('+y');
    expect(canonicalFace('-y-z')).toBe('-y');
    expect(canonicalFace('+x+y+z')).toBe('+x');
    expect(canonicalFace('-x-y-z')).toBe('-x');
    expect(canonicalFace('-y+z')).toBe('-y');
    expect(canonicalFace('+y-z')).toBe('+y');
  });

  it('a cell sits on the face where it is drawn: the edge between +Z and +X is at the +Z face’s screen-right side', () => {
    const front = CUBE_FACES.find((f) => f.preset === '+z')!;
    const cell = cellsOf(front).find((c) => c.view === '+x+z')!;
    // +Z face: right is +x, down is +y(cube): the edge to +X is in the right-hand column, middle row.
    expect([cell.column, cell.row]).toEqual([1, 0]);
    // +Y of the model is the top: the edge to +Y is in the top row.
    expect(cellsOf(front).find((c) => c.view === '+y+z')).toMatchObject({ column: 0, row: -1 });
    expect(cellsOf(front).find((c) => c.view === '-x-y+z')).toMatchObject({ column: -1, row: 1 });
  });

  it('every cell, seen from its view, lies on the cube side that faces the camera', () => {
    for (const view of CUBE_VIEWS) {
      const turn = viewTurnAlong(view.vector);
      const m = cubeMatrix(turn);
      for (const face of CUBE_FACES) {
        for (const cell of cellsOf(face).filter((c) => c.view === view.id)) {
          // The face holding the cell has a normal turned towards the viewer (the camera looks at the view's side).
          expect(apply(m, [...face.normal] as Vec)[2]).toBeGreaterThan(0.1);
          expect(cell.view).toBe(view.id);
        }
      }
    }
  });
});

describe('#290 keyboard steps between the views', () => {
  it('arrows move along X and Y, PageUp and PageDown along Z; the middle of the cube is skipped, the border stops', () => {
    expect(stepView('+z', 'ArrowRight')).toBe('+x+z');
    expect(stepView('+z', 'ArrowLeft')).toBe('-x+z');
    expect(stepView('+z', 'ArrowUp')).toBe('+y+z');
    expect(stepView('+z', 'ArrowDown')).toBe('-y+z');
    expect(stepView('+x+z', 'ArrowRight')).toBeNull();
    expect(stepView('+z', 'PageUp')).toBeNull();
    // Through the middle: from +Z backwards over the (empty) centre to −Z.
    expect(stepView('+z', 'PageDown')).toBe('-z');
    expect(stepView('-z', 'PageUp')).toBe('+z');
    expect(stepView('-x', 'ArrowRight')).toBe('+x');
    expect(stepView('+x+y+z', 'ArrowLeft')).toBe('+y+z');
    expect(stepView('+x', 'a')).toBeNull();
  });

  it('every view can be reached from every other by steps', () => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'];
    const seen = new Set<string>(['+z']);
    const queue = ['+z'];
    while (queue.length) {
      const id = queue.shift()!;
      for (const key of keys) {
        const next = stepView(id, key);
        if (next && !seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    expect(seen.size).toBe(26);
  });
});

describe('#290 Latin directions from an orientation (front and up axis)', () => {
  const orientation: ViewOrientation = { front: '+z', up: '+y' };
  const names = (o: ViewOrientation, id: string) => termsOf(CUBE_VIEWS.find((v) => v.id === id)!.vector, o);

  it('faces: front anterior, back posterior, up cranialis, down caudalis; the screen-right of the front view is sinister', () => {
    expect(names(orientation, '+z')).toEqual(['anterior']);
    expect(names(orientation, '-z')).toEqual(['posterior']);
    expect(names(orientation, '+y')).toEqual(['cranialis']);
    expect(names(orientation, '-y')).toEqual(['caudalis']);
    // The viewer faces the front and the model's own left is on the viewer's right (right-handed axes).
    expect(names(orientation, '+x')).toEqual(['sinister']);
    expect(names(orientation, '-x')).toEqual(['dexter']);
  });

  it('follows the orientation: front −X, up +Z', () => {
    const o: ViewOrientation = { front: '-x', up: '+z' };
    expect(names(o, '-x')).toEqual(['anterior']);
    expect(names(o, '+x')).toEqual(['posterior']);
    expect(names(o, '+z')).toEqual(['cranialis']);
    expect(names(o, '-z')).toEqual(['caudalis']);
    // sinister = up × front = (+z) × (−x) = −y
    expect(names(o, '-y')).toEqual(['sinister']);
    expect(names(o, '+y')).toEqual(['dexter']);
  });

  it('edges and corners compose the terms: vertical, lateral, sagittal; the last is whole, the rest are stems', () => {
    expect(names(orientation, '+y+z')).toEqual(['cranialis', 'anterior']);
    expect(names(orientation, '-x-y+z')).toEqual(['caudalis', 'dexter', 'anterior']);
    expect(names(orientation, '+x-z')).toEqual(['sinister', 'posterior']);
    const word = (term: string, form: 'stem' | 'name') =>
      ({
        cranialis: ['cranio', 'Cranialis'],
        anterior: ['antero', 'Anterior'],
        caudalis: ['caudo', 'Caudalis'],
        dexter: ['dextro', 'Dexter'],
      })[term]![form === 'stem' ? 0 : 1]!;
    expect(composeLatin(['cranialis', 'anterior'], word)).toBe('Cranioanterior');
    expect(composeLatin(['caudalis', 'dexter', 'anterior'], word)).toBe('Caudodextroanterior');
    expect(composeLatin(['anterior'], word)).toBe('Anterior');
  });

  it('26 distinct sets of terms, each a pair or triple of different axes', () => {
    const sets = CUBE_VIEWS.map((v) => names(orientation, v.id).join('+'));
    expect(new Set(sets).size).toBe(26);
  });
});
