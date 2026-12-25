import { useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { PictureView } from '../scene/types';
import { ModelViewer, type ModelViewerHandle } from './ModelViewer';

// Texts of the story, not of the app.
const TEXT = { auto: 'Automatický obrázek', own: 'Obrázek z tohoto pohledu', picture: 'Obrázek modelu' };

/** A torus as an OBJ file with no material: a shape that only shading shows. */
function torus(): string {
  const [around, across] = [96, 32];
  const vertices: string[] = [];
  const faces: string[] = [];
  for (let i = 0; i < around; i++) {
    const a = (2 * Math.PI * i) / around;
    for (let j = 0; j < across; j++) {
      const b = (2 * Math.PI * j) / across;
      const normal = [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)];
      vertices.push(
        `v ${Math.cos(a) + 0.4 * normal[0]!} ${Math.sin(a) + 0.4 * normal[1]!} ${0.4 * normal[2]!}`,
        `vn ${normal.join(' ')}`,
      );
      const at = (di: number, dj: number) => ((i + di) % around) * across + ((j + dj) % across) + 1;
      faces.push(`f ${[at(0, 0), at(1, 0), at(1, 1), at(0, 1)].map((v) => `${v}//${v}`).join(' ')}`);
    }
  }
  return `data:text/plain,${encodeURIComponent([...vertices, ...faces].join('\n'))}`;
}

const TEXTURED = {
  id: 'sample',
  url: 'fixtures/sample_model.glb',
  mainTextureUrl: 'fixtures/sample_main.png',
  textures: [{ id: 'areas', url: 'fixtures/sample_areas.png' }],
};
const BARE = { id: 'sample', url: torus() };

/** The viewer with what a form does with `takePicture` (#674); the squares behind show what is transparent. */
function WithPicture({ bare = false }: { bare?: boolean }) {
  const viewerRef = useRef<ModelViewerHandle>(null);
  const [textureId, setTextureId] = useState<string | null>(null);
  const [result, setResult] = useState<{ src: string; type: string; size: number }>();
  const take = async (view: PictureView | 'shown' | null) => {
    const taken = await viewerRef.current!.takePicture!({ view });
    if ('error' in taken) return setResult({ src: '', type: taken.error, size: 0 });
    setResult({ src: URL.createObjectURL(taken.picture), type: taken.picture.type, size: taken.picture.size });
  };
  return (
    <div>
      <ModelViewer
        ref={viewerRef}
        models={[bare ? BARE : TEXTURED]}
        activeModelId="sample"
        activeTextureId={textureId}
        textures={[
          { id: null, label: 'Povrch' },
          { id: 'areas', label: 'Oblasti' },
        ]}
        onTextureChange={setTextureId}
        areas={[{ textureId: 'areas', color: '#d22d40', label: 'Horní polokoule' }]}
        modelName="Testovací model"
        getToken={() => 'storybook-token'}
      />
      <p>
        <button type="button" onClick={() => void take(null)}>
          {TEXT.auto}
        </button>{' '}
        <button type="button" onClick={() => void take('shown')}>
          {TEXT.own}
        </button>
      </p>
      {result ? (
        <figure style={{ margin: 0, maxWidth: 390 }}>
          {result.src ? (
            <img
              src={result.src}
              alt={TEXT.picture}
              style={{
                width: '100%',
                background: 'repeating-conic-gradient(#8884 0 25%, #0000 0 50%) 0 0 / 24px 24px',
              }}
            />
          ) : null}
          <figcaption data-testid="picture-info">
            {result.type}, {result.size} B
          </figcaption>
        </figure>
      ) : null}
    </div>
  );
}

const meta = { title: 'Viewer/ModelPicture', component: WithPicture } satisfies Meta<typeof WithPicture>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Points of the automatic picture inside one square each, and their colours. */
const BROWN = [390, 165, [136, 81, 54]] as const;
const BLUE = [390, 230, [55, 99, 136]] as const;

/** The automatic picture: 780 × 540, transparent around the model, cropped to it. */
export const Automatic: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await userEvent.click(page.getByRole('button', { name: TEXT.auto }));
    const image = await page.findByRole<HTMLImageElement>('img', { name: TEXT.picture }, { timeout: 10_000 });
    await image.decode();
    await expect([image.naturalWidth, image.naturalHeight]).toEqual([780, 540]);
    const canvas = document.createElement('canvas');
    canvas.width = 780;
    canvas.height = 540;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const alpha = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3]!;
    await expect([alpha(0, 0), alpha(779, 539), alpha(390, 270)]).toEqual([0, 0, 255]);
    // The sphere fills the height but for the margin of 5 % on each side.
    await expect([alpha(390, 20), alpha(390, 34), alpha(390, 505), alpha(390, 520)]).toEqual([0, 255, 255, 0]);
    // The colours of the texture as the scene lights it: one brown and one blue square of the sphere.
    for (const [x, y, colour] of [BROWN, BLUE]) {
      const pixel = context.getImageData(x, y, 1, 1).data;
      for (let i = 0; i < 3; i++) await expect(Math.abs(pixel[i]! - colour[i]!)).toBeLessThan(12);
    }
    // Smoothed edges: along a line across the outline some pixels are partly covered.
    const lines = [100, 130, 160, 190].flatMap((y) => Array.from({ length: 200 }, (_, i) => alpha(140 + i, y)));
    await expect(lines.filter((a) => a > 0 && a < 255).length).toBeGreaterThan(1);
  },
};

const luminance = ([r, g, b]: readonly number[]) => {
  const linear = [r!, g!, b!].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
};
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** The colour behind the transparent canvas: the stage's. */
function stageColour(canvas: Element): number[] {
  for (let element: Element | null = canvas; element; element = element.parentElement) {
    const parts = getComputedStyle(element)
      .backgroundColor.match(/[\d.]+/g)!
      .map(Number);
    if (parts[3] !== 0) return parts.slice(0, 3);
  }
  return [255, 255, 255];
}

/** The picture of a model without a texture: grey, shaded from light to dark, apart from the stage behind it. */
const readableShape: Story['play'] = async ({ canvasElement }) => {
  const page = within(canvasElement);
  await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), { timeout: 30_000 });
  await userEvent.click(page.getByRole('button', { name: TEXT.auto }));
  const image = await page.findByRole<HTMLImageElement>('img', { name: TEXT.picture }, { timeout: 10_000 });
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 780;
  canvas.height = 540;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, 780, 540);
  const solid: number[][] = [];
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255) solid.push([...data.slice(i, i + 3)]);
  await expect(solid.length).toBeGreaterThan(20_000);
  await expect(solid.every((p) => Math.max(...p) - Math.min(...p) < 3)).toBe(true);
  const lights = solid.map(luminance).sort((a, b) => a - b);
  const at = (share: number) => lights[Math.floor(share * (lights.length - 1))]!;
  // Its own light and dark parts, and the whole apart from the stage.
  await expect(contrast(at(0.95), at(0.05))).toBeGreaterThan(2);
  const stage = luminance(stageColour(canvasElement.querySelector('canvas[role="application"]')!));
  await expect(contrast(at(0.5), stage)).toBeGreaterThan(1.8);
  await expect(contrast(at(0.95), stage)).toBeGreaterThan(1.25);
};

export const WithoutTexture: Story = { tags: ['webgl-render'], args: { bare: true }, play: readableShape };

export const WithoutTextureDark: Story = { ...WithoutTexture, globals: { theme: 'dark' } };
