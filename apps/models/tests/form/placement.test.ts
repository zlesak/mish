// Where an added file belongs (resolvePlacement): one row of the table for each decision.
import { describe, expect, it } from 'vitest';
import type { UploadedFileType } from '@mish/model-files';
import type { LocalCheck } from '../../src/form/checks';
import { defaultLabel, type Conflict, type FileEntry } from '../../src/form/files';
import { resolvePlacement, type Kept, type Placed, type PlacementInput } from '../../src/form/placement';

function entry(
  key: string,
  name: string,
  type: UploadedFileType | null,
  { check, ...rest }: Omit<Partial<FileEntry>, 'check'> & { check?: Partial<LocalCheck> } = {},
): FileEntry {
  return {
    key,
    file: { name, size: 10, slice: () => new Blob() },
    check: { type, errors: [], warnings: [], ...check },
    status: 'clean',
    progress: 100,
    idempotencyKey: key,
    label: defaultLabel(name),
    ...rest,
  };
}
const added = (name: string, type: UploadedFileType | null, extra: Parameters<typeof entry>[3] = {}) =>
  entry('new', name, type, { status: 'uploading', ...extra });

const other = entry('other', 'tibia.csv', 'csv');
const model = entry('model', 'femur.obj', 'obj', { uploadId: 'u-model' });
const storedModel = entry('model', 'femur.obj', 'obj', { uploadId: 's-model', stored: { role: 'MODEL' } });
const image = entry('image', 'skin.png', 'png', { uploadId: 'u-image', label: 'Povrch' });
const areas = entry('areas', 'skin.csv', 'csv', { csvOf: 'image' });
const refused = (key: string, name: string, type: UploadedFileType | null, extra: Partial<FileEntry> = {}) =>
  entry(key, name, type, { status: 'rejected', ...extra });

const second = (existing: FileEntry): Conflict => ({ kind: 'second-model', existing });
const same = (existing: FileEntry): Conflict => ({ kind: 'duplicate', existing });

interface Row {
  title: string;
  input: Partial<PlacementInput> & { candidate: FileEntry };
  expected: Partial<Placed> | Kept;
  /** What the added file takes along. */
  takes?: Partial<FileEntry>;
}

const table: Row[] = [
  {
    title: 'nothing in the way: at the end, nothing goes',
    input: { candidate: added('a.png', 'png'), entries: [model] },
    expected: { at: Infinity, removed: [] },
    takes: { tookPlaceOf: undefined, answer: undefined },
  },
  {
    title: 'kept: the same name',
    input: { candidate: added('skin.png', 'png'), entries: [image], found: same(image), choice: 'keep' },
    expected: { keep: 'image' },
  },
  {
    title: 'kept: a second model',
    input: { candidate: added('b.glb', 'glb'), entries: [model], found: second(model), choice: 'keep' },
    expected: { keep: 'model' },
  },
  {
    title: "kept: the GLB's own textures, the model row stays",
    input: {
      candidate: added('a.png', 'png'),
      entries: [model],
      found: { kind: 'glb-textures', model, embedded: 1 },
      choice: 'keep',
    },
    expected: { keep: 'model' },
  },
  {
    title: "a picture added next to the GLB's own textures",
    input: {
      candidate: added('a.png', 'png'),
      entries: [model],
      found: { kind: 'glb-textures', model, embedded: 1 },
      choice: 'additional',
    },
    expected: { at: Infinity, removed: [], mode: 'additional' },
  },
  {
    title: "a picture in the place of the GLB's own textures",
    input: {
      candidate: added('a.png', 'png'),
      entries: [model],
      found: { kind: 'glb-textures', model, embedded: 1 },
      choice: 'replace',
    },
    expected: { at: Infinity, removed: [], mode: 'replace' },
  },
  {
    title: 'refused files of the name give way, in the place of the first',
    input: {
      candidate: added('a.png', 'png'),
      entries: [other, refused('r1', 'a.png', 'png'), image, refused('r2', 'a.png', 'png')],
      spent: [refused('r1', 'a.png', 'png', { label: 'Kost' }), refused('r2', 'a.png', 'png')],
    },
    expected: { at: 1, removed: ['r1', 'r2'] },
    takes: { tookOver: true, label: 'Kost', tookPlaceOf: ['r1'] },
  },
  {
    title: 'the answer about a GLB goes on to the corrected model file, judged by its name',
    input: {
      candidate: added('A.GLB', null),
      entries: [refused('r1', 'a.glb', null)],
      spent: [refused('r1', 'a.glb', null)],
      mode: 'replace',
    },
    expected: { at: 0, removed: ['r1'] },
    takes: { answer: 'replace' },
  },
  {
    title: 'a corrected picture takes no answer',
    input: {
      candidate: added('a.png', 'png'),
      entries: [refused('r1', 'a.png', 'png')],
      spent: [refused('r1', 'a.png', 'png')],
      mode: 'replace',
    },
    expected: { at: 0 },
    takes: { answer: undefined },
  },
  {
    title: 'with no answer in force the corrected model keeps the earlier one',
    input: {
      candidate: added('a.glb', 'glb'),
      entries: [refused('r1', 'a.glb', 'glb')],
      spent: [refused('r1', 'a.glb', 'glb', { answer: 'additional' })],
    },
    expected: { at: 0 },
    takes: { answer: 'additional' },
  },
  {
    title: 'a picture replaces its namesake: same place, same name for students',
    input: {
      candidate: added('skin.png', 'png'),
      entries: [model, image, other],
      found: same(image),
      choice: 'replace',
    },
    expected: { at: 1, removed: ['image'] },
    takes: { label: 'Povrch', standsFor: ['u-image'], tookPlaceOf: ['image'], replaced: undefined, answer: undefined },
  },
  {
    title: 'a file replaced twice stands for both uploads and keeps the stored one',
    input: {
      candidate: added('skin.jpg', 'jpeg', { tookPlaceOf: ['r0'] }),
      entries: [
        entry('image', 'skin.jpg', 'jpeg', {
          uploadId: 'u2',
          standsFor: ['u1'],
          tookPlaceOf: ['first'],
          replaced: storedModel,
        }),
      ],
      found: same(
        entry('image', 'skin.jpg', 'jpeg', {
          uploadId: 'u2',
          standsFor: ['u1'],
          tookPlaceOf: ['first'],
          replaced: storedModel,
        }),
      ),
      choice: 'replace',
    },
    expected: { removed: ['image'] },
    takes: { standsFor: ['u2', 'u1'], tookPlaceOf: ['image', 'first', 'r0'], replaced: storedModel },
  },
  {
    title: 'a stored file comes back when its replacement is removed',
    input: {
      candidate: added('femur.obj', 'obj'),
      entries: [storedModel],
      found: same(storedModel),
      choice: 'replace',
      mode: 'additional',
    },
    expected: { at: 0, removed: ['model'] },
    takes: { replaced: storedModel, answer: undefined },
  },
  {
    title: 'a stored model takes along the mode it had',
    input: {
      candidate: added('b.glb', 'glb'),
      entries: [storedModel],
      found: second(storedModel),
      choice: 'replace',
      mode: 'additional',
    },
    expected: { removed: ['model'] },
    takes: { replaced: { ...storedModel, restoreMode: 'additional' }, answer: 'additional' },
  },
  {
    title: 'a second model with no answer in force keeps the earlier one',
    input: {
      candidate: added('b.glb', 'glb'),
      entries: [entry('model', 'a.glb', 'glb', { answer: 'replace' })],
      found: second(entry('model', 'a.glb', 'glb', { answer: 'replace' })),
      choice: 'replace',
    },
    expected: { at: 0, removed: ['model'] },
    takes: { answer: 'replace', standsFor: [] },
  },
  {
    title: 'an areas file stays with the texture of the one it replaces',
    input: { candidate: added('skin.csv', 'csv'), entries: [image, areas], found: same(areas), choice: 'replace' },
    expected: { at: 1, removed: ['areas'] },
    takes: { csvOf: 'image', label: 'skin' },
  },
  {
    title: 'refused namesakes go after the replaced file, and do not count for its place',
    input: {
      candidate: added('skin.png', 'png'),
      entries: [refused('r1', 'skin.png', 'png'), model, image],
      spent: [refused('r1', 'skin.png', 'png')],
      found: same(image),
      choice: 'replace',
    },
    expected: { at: 1, removed: ['image', 'r1'] },
    takes: { tookOver: true, tookPlaceOf: ['image', 'r1'] },
  },
  {
    title: 'a GLB with a texture of its own keeps the answer once the other model is out',
    input: {
      candidate: added('b.glb', 'glb', { check: { embeddedTextures: 1 } }),
      entries: [model],
      found: second(model),
      choice: 'replace',
      mode: 'replace',
    },
    expected: { modeAfter: 'replace' },
  },
  {
    title: 'a GLB without a texture of its own asks afresh',
    input: {
      candidate: added('b.glb', 'glb'),
      entries: [model],
      found: second(model),
      choice: 'replace',
      mode: 'replace',
    },
    expected: { modeAfter: undefined },
  },
  {
    title: 'only a GLB has a texture of its own',
    input: {
      candidate: added('b.obj', 'obj', { check: { embeddedTextures: 1 }, answer: 'replace' }),
      entries: [],
    },
    expected: { modeAfter: undefined },
  },
  {
    title: 'areas replaced while they have no texture yet take none along, and keep what the added one has',
    input: {
      candidate: added('skin.csv', 'csv', { csvOf: 'image' }),
      entries: [entry('areas', 'skin.csv', 'csv')],
      found: same(entry('areas', 'skin.csv', 'csv')),
      choice: 'replace',
    },
    expected: { at: 0, removed: ['areas'] },
    takes: { csvOf: 'image' },
  },
  {
    title: 'a JPEG replaces its namesake under the same name for students',
    input: {
      candidate: added('skin.jpg', 'jpeg'),
      entries: [entry('image', 'skin.jpg', 'jpeg', { label: 'Povrch' })],
      found: same(entry('image', 'skin.jpg', 'jpeg', { label: 'Povrch' })),
      choice: 'replace',
    },
    expected: { at: 0, removed: ['image'] },
    takes: { label: 'Povrch' },
  },
  {
    title: 'the answer about a GLB goes on to a corrected OBJ too',
    input: {
      candidate: added('a.obj', 'obj'),
      entries: [refused('r1', 'a.obj', 'obj')],
      spent: [refused('r1', 'a.obj', 'obj')],
      mode: 'replace',
    },
    expected: { at: 0, removed: ['r1'] },
    takes: { answer: 'replace' },
  },
];

describe('resolvePlacement', () => {
  it.each(table)('$title', ({ input, expected, takes }) => {
    const result = resolvePlacement({
      entries: [],
      spent: [],
      found: undefined,
      choice: undefined,
      mode: 'undecided',
      ...input,
    });
    if ('keep' in expected) {
      expect(result).toEqual(expected);
      return;
    }
    const placed = result as Placed;
    for (const [field, value] of Object.entries(expected)) expect(placed[field as keyof Placed], field).toEqual(value);
    const { candidate } = placed;
    for (const [field, value] of Object.entries(takes ?? {}))
      expect(candidate[field as keyof FileEntry], field).toEqual(value);
  });
});
