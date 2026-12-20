// #43: the colour check of the upload form (@mish/model-files AREA_COLOR_TOLERANCE) says "present" exactly when the
// viewer's mask (@mish/3d-viewer COLOR_TOLERANCE) will highlight the area, so both use one tolerance per channel. The
// packages do not depend on each other; this static check keeps the two numbers equal. Read as text.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const constant = (file: string, name: string) => {
  const match = new RegExp(`export const ${name} = (\\d+);`).exec(readFileSync(path.join(root, file), 'utf8'));
  return match ? Number(match[1]) : undefined;
};

describe('area colour tolerance (#43)', () => {
  it('the upload form checks colours with the tolerance the viewer highlights with', () => {
    const viewer = constant('packages/3d-viewer/src/scene/textureMask.ts', 'COLOR_TOLERANCE');
    expect(viewer).toBeTypeOf('number');
    expect(constant('packages/model-files/src/colors.ts', 'AREA_COLOR_TOLERANCE')).toBe(viewer);
  });

  it('and treats the same pixels as transparent (outside every area)', () => {
    const viewer = constant('packages/3d-viewer/src/scene/textureMask.ts', 'ALPHA_THRESHOLD');
    expect(viewer).toBeTypeOf('number');
    expect(constant('packages/model-files/src/colors.ts', 'AREA_ALPHA_THRESHOLD')).toBe(viewer);
  });
});
