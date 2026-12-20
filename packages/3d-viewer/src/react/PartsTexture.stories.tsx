import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, waitFor, within } from 'storybook/test';
import type { ViewerArea } from './areas';
import { ModelViewer } from './ModelViewer';
import { PARTS_TEXTURE_STORAGE_KEY } from './partsTexture';

// #455: the areas texture over the main texture ("Textura oblastí" in "Vzhled"). Its own stories file, so the callout
// stories of ModelViewer.stories.tsx stay as they are.

const areas: ViewerArea[] = [
  { textureId: 'bands', color: '#d22d40', label: 'Severní čepička' },
  { textureId: 'bands', color: '#2d6fd2', label: 'Rovník' },
  { textureId: 'bands', color: '#2da84a', label: 'Jižní dvojice' },
];

/**
 * The areas of the JPEG stories: the bands' and yellow, pale blue, pale green and blue discs between them (the pale ones
 * are colours of the femur's CSV: light, so a JPEG's noise reaches far into them).
 */
const jpegAreas: ViewerArea[] = [
  ...areas,
  { textureId: 'bands', color: '#e0a000', label: 'Žluté terče' },
  { textureId: 'bands', color: '#8e9fe7', label: 'Bledě modrý terč' },
  { textureId: 'bands', color: '#87ffc2', label: 'Bledě zelený terč' },
  { textureId: 'bands', color: '#1030d0', label: 'Modré terče' },
];

/**
 * The bands of sample_bands.png with yellow, pale and blue discs in the white, painted on a canvas (smooth edges) and
 * saved as a JPEG of quality 0.6 – the fringe and ringing of a real areas texture (QA of #455), made in the browser.
 */
async function jpegBands(size: number): Promise<string> {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  const rect = (colour: string, u0: number, v0: number, u1: number, v1: number) => {
    context.fillStyle = colour;
    context.fillRect(u0 * size, v0 * size, (u1 - u0) * size, (v1 - v0) * size);
  };
  const disc = (colour: string, u: number, v: number, radius: number) => {
    context.fillStyle = colour;
    context.beginPath();
    context.arc(u * size, v * size, radius * size, 0, 2 * Math.PI);
    context.fill();
  };
  rect('#ffffff', 0, 0, 1, 1);
  rect('#d22d40', 0, 0, 1, 0.28);
  rect('#2d6fd2', 0, 0.42, 1, 0.58);
  rect('#2da84a', 0.05, 0.66, 0.2, 0.88);
  rect('#2da84a', 0.55, 0.66, 0.7, 0.88);
  for (let u = 0.1; u < 1; u += 0.4) disc('#e0a000', u, 0.35, 0.045);
  disc('#8e9fe7', 0.3, 0.35, 0.045);
  disc('#87ffc2', 0.7, 0.35, 0.045);
  for (let u = 0.3; u < 1; u += 0.4) disc('#1030d0', u, 0.77, 0.06);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 });
  return URL.createObjectURL(blob);
}

/** The models detail in small: a texture switch (main texture "Povrch", areas texture "Pásy") and the areas. */
function Detail({
  size = '',
  bandsUrl,
  shownAreas = areas,
}: {
  size?: '' | '_2k';
  /** Another areas texture (the JPEG stories). */
  bandsUrl?: string;
  shownAreas?: ViewerArea[];
}) {
  const [texture, setTexture] = useState<string | null>('bands');
  return (
    <ModelViewer
      models={[
        {
          id: 'sample',
          url: 'fixtures/sample_model.glb',
          main: true,
          mainTextureUrl: `fixtures/sample_main${size}.png`,
          textures: [{ id: 'bands', url: bandsUrl ?? `fixtures/sample_bands${size}.png` }],
        },
      ]}
      activeModelId="sample"
      activeTextureId={texture}
      textures={[
        { id: null, label: 'Povrch' },
        { id: 'bands', label: 'Pásy' },
      ]}
      onTextureChange={setTexture}
      areas={shownAreas}
      getToken={() => 'storybook-token'}
    />
  );
}

const meta = {
  title: 'Viewer/PartsTexture',
  component: Detail,
  // The remembered choice must not leak into other stories (the preview iframe keeps its localStorage).
  beforeEach: () => {
    window.localStorage.removeItem(PARTS_TEXTURE_STORAGE_KEY);
    return () => window.localStorage.removeItem(PARTS_TEXTURE_STORAGE_KEY);
  },
} satisfies Meta<typeof Detail>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The sphere with fixtures/sample_bands.png (three coloured areas on white) over fixtures/sample_main.png (a dark
 * checker). The test-runner (tag `parts-over-main`, .storybook/test-runner.ts) takes the canvas as it is, with
 * "Průhledná proti hlavní textuře", with the main texture alone and as it is again, and checks that between the areas
 * the checker shows, the areas keep their colour, no light pixel is left at their edges (no rim) and switching back
 * restores the plain texture. The screenshots are kept in dist/parts-over-main/.
 */
export const PartsTextureOverMain: Story = {
  tags: ['webgl-render', 'parts-over-main'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await page.findByRole('application');
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model="sample"]')).not.toBeNull(), {
      timeout: 30_000,
    });
  },
};

/**
 * The same at 2048² (`sample_bands_2k.png` over `sample_main_2k.png`): the sphere samples them *minified*, through
 * mipmaps, as a real 4096² areas texture is drawn on a real canvas. A key of the filtered colour would leave a light
 * line along every area's edge here (the #455 review); the premultiplied coverage leaves none.
 */
export const PartsTextureOverMainMinified: Story = {
  ...PartsTextureOverMain,
  args: { size: '_2k' },
};

/**
 * A JPEG areas texture (quality 0.6, 2048², made in the browser: `jpegBands`) over `sample_main_2k.png`, at the default
 * view: the JPEG's pale fringe around every area and its ringing specks in the white must not show over the main
 * texture (QA of #455: a pale hairline along yellow and blue areas), and the pale areas must be drawn whole, not
 * see-through along their edges (review r4). The runner checks every pixel over the main texture against a mix of an
 * area's colour and the main texture there.
 */
export const PartsTextureOverMainJpeg: Story = {
  ...PartsTextureOverMain,
  args: { size: '_2k', shownAreas: jpegAreas },
  loaders: [async () => ({ bandsUrl: await jpegBands(2048) })],
  render: (args, { loaded }) => <Detail {...args} bandsUrl={loaded['bandsUrl'] as string} />,
};

/** The same JPEG at 256² over `sample_main.png`: magnified (several pixels a texel), the fringe would be a line. */
export const PartsTextureOverMainJpegMagnified: Story = {
  ...PartsTextureOverMain,
  args: { shownAreas: jpegAreas },
  loaders: [async () => ({ bandsUrl: await jpegBands(256) })],
  render: (args, { loaded }) => <Detail {...args} bandsUrl={loaded['bandsUrl'] as string} />,
};
