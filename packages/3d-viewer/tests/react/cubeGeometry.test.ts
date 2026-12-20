import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAMERA_POSITION,
  DEFAULT_TARGET,
  PRESET_DIRECTIONS,
  VIEW_PRESETS,
  type ViewPreset,
} from '../../src/scene/CameraActions';
import {
  awayFaces,
  CUBE_FACES,
  CUBE_TURN,
  CUBE_VIEWS,
  cellsOf,
  composeLatin,
  currentView,
  cubeLabel,
  cubeMatrix,
  cubeTransform,
  DEFAULT_CAMERA_TURN,
  faceTransform,
  stepView,
  termsOf,
  turned,
  viewText,
  type ViewOrientation,
} from '../../src/react/cubeGeometry';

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

/** The orientation the camera arrives with at a preset view (the scene's own direction, up +y). */
const viewTurn = (preset: ViewPreset) => cameraFrom(PRESET_DIRECTIONS[preset]);
const viewTurnAlong = (direction: readonly number[]) => cameraFrom(direction);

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
        // Orbiting over the pole from this side: a hair towards it, as the camera arrives when the user turns it there.
        const side3 = PRESET_DIRECTIONS[side];
        const turn = cameraFrom([side3[0] * 0.01, pole === '+y' ? 1 : -1, side3[2] * 0.01]);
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
    expect(currentView(viewTurn('-y'))).toBe('-y');
  });

  it('between the views (the default 3/4 view, a keyboard turn of 7.5°) none is current', () => {
    expect(currentView(DEFAULT_CAMERA_TURN)).toBeNull();
    expect(currentView(cameraFrom([Math.sin(0.131), 0, Math.cos(0.131)]))).toBeNull();
    expect(currentView(cameraFrom([Math.sin(0.05), 0, Math.cos(0.05)]))).toBe('+z');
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

// #305: the cube is not one CSS 3D rendering context (WebKit's snapshot flattens each element's transform on its own and
// painted one face, in the wrong place): each part carries the cube's turn in front of its own transform, and the faces
// turned away are listed instead of `backface-visibility`.
describe('#305 parts that carry the whole matrix', () => {
  it('a part is the cube’s turn (a custom property) in front of its own transform', () => {
    expect(CUBE_TURN).toBe('--cube-turn');
    expect(turned('matrix3d(1)')).toBe('var(--cube-turn) matrix3d(1)');
  });

  it('three faces look at the camera in an oblique view, the opposite three are turned away', () => {
    // The default view looks from the front, right and above: +Z, −X (the cube's left) and +Y are seen.
    expect(awayFaces(DEFAULT_CAMERA_TURN).sort()).toEqual(['+x', '-y', '-z']);
    // From the other corner (behind, left and below) it is the other way round.
    expect(awayFaces(cameraFrom([-1, -1, -1])).sort()).toEqual(['+x', '+y', '+z']);
  });

  it.each(VIEW_PRESETS)('seen from %s, that face is not turned away and the one opposite it is', (preset) => {
    const away = awayFaces(cameraFrom(PRESET_DIRECTIONS[preset]));
    const opposite = (preset.startsWith('+') ? '-' : '+') + preset[1];
    expect(away).not.toContain(preset);
    expect(away).toContain(opposite);
  });
});
