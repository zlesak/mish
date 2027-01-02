// Random chapter documents and edits of them, over a small pool of ids and words so that they collide.
import fc from 'fast-check';
import type { CompareSide } from '../../src/compare/index.js';

const word = fc.constantFrom('sval', 'kost', 'kloub', 'a', 'v', 'se', ',', '.', 'žíla', 'čelo', '<b>šíp</b>');
const text = fc.array(word, { maxLength: 8 }).map((w) => w.join(' '));
const id = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l');

type Made = { id: string; type: string; data: Record<string, unknown> };

const items = text.map((content) => ({ content, items: [] }));
const body = fc.oneof(
  { weight: 5, arbitrary: text.map((t) => ({ type: 'paragraph', data: { text: t } })) },
  { weight: 3, arbitrary: text.map((t) => ({ type: 'header', data: { text: t, level: 1 } })) },
  { weight: 1, arbitrary: text.map((t) => ({ type: 'header', data: { text: t, level: 2 } })) },
  { weight: 1, arbitrary: fc.array(items, { maxLength: 4 }).map((i) => ({ type: 'list', data: { items: i } })) },
  {
    weight: 1,
    arbitrary: fc
      .array(fc.array(text, { maxLength: 3 }), { maxLength: 4 })
      .map((content) => ({ type: 'table', data: { withHeadings: false, content } })),
  },
  { weight: 1, arbitrary: text.map((t) => ({ type: 'image', data: { file: { imageId: 'x' }, alt: t, caption: '' } })) },
);

const blocks: fc.Arbitrary<Made[]> = fc.uniqueArray(
  fc.tuple(id, body).map(([key, b]) => ({ id: key, ...b })),
  { maxLength: 12, selector: (b) => b.id },
);

type Edit = { kind: number; at: number; to: number; with: Omit<Made, 'id'> };
const edit = fc.record({ kind: fc.nat(4), at: fc.nat(20), to: fc.nat(20), with: body });

function apply(source: readonly Made[], edits: readonly Edit[]): Made[] {
  const out = [...source];
  edits.forEach((e, n) => {
    const at = out.length ? e.at % out.length : 0;
    if (e.kind === 0) out.splice(at, 0, { id: `new${n}`, ...e.with });
    else if (out.length === 0) return;
    else if (e.kind === 1) out.splice(at, 1);
    else if (e.kind === 2) {
      const [moved] = out.splice(at, 1);
      out.splice(e.to % (out.length + 1), 0, moved!);
    } else if (e.kind === 3) out[at] = { id: out[at]!.id, ...e.with };
    // A new id for the same block, as a cut and paste in the editor gives.
    else out[at] = { ...out[at]!, id: `renamed${n}` };
  });
  return out;
}

const settings = (made: readonly Made[], seed: number) => {
  const headers = made.filter((b) => b.type === 'header' && b.data['level'] === 1);
  const picked = headers.filter((_, i) => (seed >> i) & 1);
  return {
    subchapterModels: Object.fromEntries(picked.map((b, i) => [b.id, `m${(seed + i) % 3}`])),
    mainAreas: [
      ...(seed % 3 ? [{ headingBlockId: null, textureId: 't', areaId: `a${seed % 2}` }] : []),
      ...picked.map((b) => ({ headingBlockId: b.id, textureId: 't', areaId: `a${seed % 2}` })),
    ],
  };
};

const side = (made: Made[], seed: number): CompareSide => ({
  name: `n${seed % 2}`,
  content: { time: seed, blocks: made },
  ...settings(made, seed),
});

/** An older state and a newer one made from it by edits, or, now and then, two unrelated ones. */
export const states: fc.Arbitrary<[CompareSide, CompareSide]> = fc
  .tuple(blocks, fc.array(edit, { maxLength: 8 }), blocks, fc.nat(9), fc.nat(1000), fc.nat(1000))
  .map(([a, edits, other, pick, s, t]) => [side(a, s), side(pick === 0 ? other : apply(a, edits), t)]);
