import { useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { PictureView } from '../scene/types';
import { ModelViewer, type ModelViewerHandle } from './ModelViewer';

// Texts of the story, not of the app.
const TEXT = { auto: 'Automatický obrázek', own: 'Obrázek z tohoto pohledu', picture: 'Obrázek modelu' };

/** The viewer with what a form does with `takePicture` (#674); the squares behind show what is transparent. */
function WithPicture() {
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
        models={[
          {
            id: 'sample',
            url: 'fixtures/sample_model.glb',
            mainTextureUrl: 'fixtures/sample_main.png',
            textures: [{ id: 'areas', url: 'fixtures/sample_areas.png' }],
          },
        ]}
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
    const alpha = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3];
    await expect([alpha(0, 0), alpha(779, 539), alpha(390, 270)]).toEqual([0, 0, 255]);
    // The sphere fills the height but for the margin of 5 % on each side.
    await expect([alpha(390, 20), alpha(390, 34), alpha(390, 505), alpha(390, 520)]).toEqual([0, 255, 255, 0]);
  },
};
