// @vitest-environment jsdom
// #286 (MOD-024): the chapter's scene hands the viewer area callouts only where the host asks for them – the reader and the
// student preview do, the model panel of the editor does not.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SceneView from '../../src/reader/SceneView';

const viewer = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('@mish/3d-viewer', async (original) => {
  const actual = await original<typeof import('@mish/3d-viewer')>();
  return {
    ...actual,
    ModelViewer: (props: Record<string, unknown>) => {
      viewer.last = props;
      return null;
    },
  };
});
vi.mock('@mish/auth', () => ({ getAccessToken: () => null }));

afterEach(() => {
  cleanup();
  viewer.last = null;
});

const models = [{ id: 'femur', name: 'Femur', model: { id: 'f1' }, mainTexture: { textureFileId: 't0' } }];

describe('#286 area callouts of the chapter scene', () => {
  it('SceneView passes areaCallouts on when the host asks, and leaves the default (off) when it does not', () => {
    render(
      <SceneView
        models={models}
        activeModelId="femur"
        viewerRef={createRef()}
        onAreas={() => undefined}
        areaCallouts
      />,
    );
    expect(viewer.last?.['areaCallouts']).toBe(true);
    cleanup();
    render(<SceneView models={models} activeModelId="femur" viewerRef={createRef()} onAreas={() => undefined} />);
    expect(viewer.last).not.toBeNull();
    expect('areaCallouts' in viewer.last!).toBe(false);
  });

  it("the reader and the student preview ask for them, the editor's model panel does not", () => {
    const source = (file: string) => readFileSync(path.join(import.meta.dirname, '../../src', file), 'utf8');
    const scene = (text: string) => text.match(/<Scene\b[\s\S]*?\/>/)?.[0] ?? '';
    expect(scene(source('reader/ChapterReader.tsx'))).toMatch(/\bareaCallouts\b/);
    expect(scene(source('editor/StudentPreview.tsx'))).toMatch(/\bareaCallouts\b/);
    expect(scene(source('editor/ModelsPanel.tsx'))).not.toMatch(/areaCallouts/);
    expect(scene(source('editor/ModelsPanel.tsx'))).toContain('<Scene');
  });
});
