import type { Meta, StoryObj } from '@storybook/react';
import type { ViewerArea } from './areas';
import { ModelViewer } from './ModelViewer';

// Sample data for stories. In the apps models, areas and names come from the API and the text catalog (FE-06).
// fixtures/sample_model.glb (scripts/make-fixture.mjs: a sphere with an embedded gradient texture, 33 kB) is served
// by Storybook (staticDirs).
const areas: ViewerArea[] = [
  { textureId: 'areas', color: '#d22d40', label: 'Horní polokoule' },
  { textureId: 'areas', color: '#2d6fd2', label: 'Rovník' },
  { textureId: 'areas', color: '#2da84a', label: 'Dolní polokoule' },
];

const poster = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e6ebee"/><ellipse cx="160" cy="90" rx="70" ry="80" fill="#b07a55"/></svg>',
  )}`,
  alt: 'Náhled modelu: barevná koule s mřížkou',
};

const meta = {
  title: 'Viewer/ModelViewer',
  component: ModelViewer,
  args: {
    models: [{ id: 'sample', url: 'fixtures/sample_model.glb', main: true }],
    activeModelId: 'sample',
    modelName: 'Testovací model',
    areas,
    getToken: () => 'storybook-token',
  },
} satisfies Meta<typeof ModelViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The test GLB drawn by WebGL 2; the test-runner checks the perf mark and that the canvas is not empty. */
export const WithModel: Story = { tags: ['webgl-render'] };

/** No WebGL 2 (e.g. an old browser or disabled GPU): message, poster and the area list – never an empty canvas. */
export const WithoutWebGL: Story = {
  tags: ['settled'],
  args: { detectWebGL2: () => false, poster },
};

/** The model file cannot be downloaded (404): an error with retry; the rest of the page keeps working. */
export const LoadError: Story = {
  tags: ['settled'],
  args: { models: [{ id: 'missing', url: 'fixtures/missing.glb' }], activeModelId: 'missing' },
};

/** An area highlighted from outside (controlled), announced in the live region. */
export const AreaSelected: Story = {
  tags: ['webgl-render'],
  args: { highlightedArea: areas[1] },
};
