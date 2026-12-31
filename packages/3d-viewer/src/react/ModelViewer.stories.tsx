import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { QuizArea, ViewerArea } from './areas';
import { ModelViewer, type ExploreViewerProps } from './ModelViewer';
import { openedPanel } from './openedPanel.stories.helper';

// Sample data for stories. In the apps models, areas and names come from the API and the text catalog (FE-06).
// fixtures/sample_model.glb (scripts/make-fixture.mjs: a sphere with an embedded gradient texture, 33 kB) and
// fixtures/sample_model_meshopt.glb (the same sphere, geometry compressed with EXT_meshopt_compression, 20 kB) are
// served by Storybook (staticDirs).
const areas: ViewerArea[] = [
  { textureId: 'areas', color: '#d22d40', label: 'Horní polokoule' },
  { textureId: 'areas', color: '#2d6fd2', label: 'Rovník' },
  { textureId: 'areas', color: '#2da84a', label: 'Dolní polokoule' },
];

// The areas of a texture question (M3-6) as an attempt has them: letters and colours, no names (#41, R50).
const letterAreas: QuizArea[] = [
  { textureId: 'areas', color: '#d22d40', letter: 'A', quizArea: true },
  { textureId: 'areas', color: '#2d6fd2', letter: 'B', quizArea: true },
  { textureId: 'areas', color: '#2da84a', letter: 'C', quizArea: true },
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

/**
 * GLB with Meshopt-compressed geometry (R28, what the conversion of M2-12 produces) and its lossless PNG texture: the
 * viewer loads the Meshopt decoder on demand. Without `setMeshoptDecoder` the model cannot be parsed and the
 * test-runner fails (no `mish:model-rendered`).
 */
export const WithMeshoptModel: Story = {
  tags: ['webgl-render'],
  args: {
    models: [{ id: 'sample-meshopt', url: 'fixtures/sample_model_meshopt.glb' }],
    activeModelId: 'sample-meshopt',
  },
};

/** No WebGL 2 (e.g. an old browser or disabled GPU): message, poster and the area list – never an empty canvas. */
export const WithoutWebGL: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { detectWebGL2: () => false, poster },
};

/** The model file is broken (only a GLB header): an error with retry; the rest of the page keeps working. */
export const LoadError: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'error' },
  args: {
    models: [{ id: 'broken', url: 'data:model/gltf-binary;base64,Z2xURgIAAAAMAAAA' }],
    activeModelId: 'broken',
  },
  play: async ({ canvasElement }) => expectNoticeOverStage(canvasElement),
};

/** A model that never arrives: the progress with its cancel button lies over the canvas and takes the click. */
export const Loading: Story = {
  args: { models: [{ id: 'slow', url: 'fixtures/never.glb' }], activeModelId: 'slow' },
  beforeEach: () => {
    const fetch = window.fetch;
    window.fetch = (input, init) =>
      input === 'fixtures/never.glb' ? new Promise(() => undefined) : fetch(input, init);
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvasElement }) => {
    const cancel = await within(canvasElement).findByRole('button', { name: 'Zrušit načítání' });
    cancel.scrollIntoView({ block: 'center' });
    const box = cancel.getBoundingClientRect();
    await expect(cancel.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true);
  },
};

/** A texture that cannot be read: the model is drawn without it and the notice says which of the two failed. */
export const TextureError: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'error' },
  args: {
    models: [{ id: 'sample', url: 'fixtures/sample_model.glb', mainTextureUrl: 'data:image/png;base64,AAAA' }],
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText('Texturu se nepodařilo načíst', {}, { timeout: 10_000 });
    await expect(canvasElement.querySelector('[data-rendered-model="sample"]')).not.toBeNull();
  },
};

/** #614 on a phone: the notice above the stage, the tools for the model away. */
export const LoadErrorPhone: Story = { ...LoadError, tags: ['settled', 'viewport-393'] };

/** #614: "Zkusit znovu" is drawn above the stage, nothing over it; the tools for the model are not to be seen. */
async function expectNoticeOverStage(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  const retry = await page.findByRole('button', { name: 'Zkusit znovu' });
  const stage = canvasElement.querySelector('[data-tip-bounds]')!.getBoundingClientRect();
  const box = retry.getBoundingClientRect();
  await expect(box.bottom).toBeLessThanOrEqual(stage.top);
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  await expect(retry.contains(hit)).toBe(true);
  // Waited for: under reduced motion the change still takes a (0.01 ms) transition.
  for (const tool of canvasElement.querySelectorAll('[data-scene-overlay][inert]'))
    await waitFor(() => expect(getComputedStyle(tool).visibility).toBe('hidden'));
  await expect(canvasElement.querySelectorAll('[data-scene-overlay][inert]')).toHaveLength(2);
}

/** #720: the browser takes the graphics context away (WEBGL_lose_context), gives it back, and takes it for good. */
export const LostContext: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const drawn = () =>
      waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), { timeout: 30_000 });
    const message = () => view.queryByText('3D model se přestal zobrazovat');
    const said = () => waitFor(() => expect(message()).not.toBeNull(), { timeout: 5_000 });
    const context = () => canvasElement.querySelector('canvas')!.getContext('webgl2')!;
    await drawn();
    const extension = context().getExtension('WEBGL_lose_context')!;
    extension.loseContext();
    await said();
    extension.restoreContext();
    await waitFor(() => expect(message()).toBeNull());
    await expect(context().isContextLost()).toBe(false);
    extension.loseContext();
    await said();
    const lost = canvasElement.querySelector('canvas');
    await userEvent.click(view.getByRole('button', { name: 'Zkusit znovu' }));
    await waitFor(() => expect(canvasElement.querySelector('canvas')).not.toBe(lost));
    await drawn();
    await expect(message()).toBeNull();
    await expect(context().isContextLost()).toBe(false);
  },
};

/** An area highlighted from outside (controlled), announced in the live region. */
export const AreaSelected: Story = {
  tags: ['webgl-render'],
  args: { highlightedArea: areas[1] },
};

/** A file of the model answers 404 (a draft for a student, a deleted or replaced model): "Model teď není dostupný" (#50). */
export const Unavailable: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'unavailable' },
  args: { models: [{ id: 'gone', url: 'fixtures/gone.glb' }], activeModelId: 'gone' },
};

/**
 * The list of areas with a search (#243, #668): typing filters the options (case and diacritics ignored), ↓ moves the
 * active option. The test-runner runs axe on the list in both modes and checks 320 px; without WebGL here so the
 * story settles in every runner.
 */
export const AreaSearch: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { detectWebGL2: () => false, poster },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await openPanel(canvasElement);
    const box = page.getByRole('combobox', { name: 'Oblasti modelu' });
    await userEvent.type(box, 'pol');
    await userEvent.keyboard('{ArrowDown}');
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual(['Horní polokoule', 'Dolní polokoule']);
    await expect(box.getAttribute('aria-activedescendant')).toBeTruthy();
  },
};

/**
 * Areas of the shown texture only (#243): the model has two other textures with their own areas; the host shows
 * `parts2`, so only its areas are offered (with the main texture, `activeTextureId: null`, there is no list).
 */
export const AreasOfShownTexture: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: {
    detectWebGL2: () => false,
    poster,
    activeTextureId: 'parts2',
    areas: [
      { textureId: 'parts1', color: '#d22d40', label: 'Hlavice' },
      { textureId: 'parts2', color: '#2d6fd2', label: 'Diafýza' },
      { textureId: 'parts2', color: '#2da84a', label: 'Epifýza' },
    ],
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await openPanel(canvasElement);
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual(['Diafýza', 'Epifýza']);
  },
};

/**
 * Quiz mode (#41, M3-6): areas by letters only – the row says "Vybraná oblast: B", there is no list of areas (the
 * host has its own control). Clicking the model selects the area's letter.
 */
export const QuizLetters: Story = {
  tags: ['webgl-render'],
  args: { mode: 'quiz', areas: letterAreas, highlightedArea: letterAreas[1]!, modelName: undefined },
};

/** Quiz mode without WebGL 2: the message; the host's own control is the way to answer. */
export const QuizLettersWithoutWebGL: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { mode: 'quiz', areas: letterAreas, detectWebGL2: () => false },
};

/**
 * Result of a quiz question (#40): the correct area is outlined (dashed black-and-white line and hatching, visible
 * without colour) and named under the scene, next to the student's own selection.
 */
export const QuizCorrectArea: Story = {
  tags: ['webgl-render'],
  args: {
    mode: 'quiz',
    areas: letterAreas,
    highlightedArea: letterAreas[0]!,
    correctArea: { textureId: 'areas', color: '#2da84a' },
    modelName: undefined,
  },
};

// #286, #302 area callouts: a point on the model, a short line and a chip with the name per area (the look of the landing
// page's stage), switched by "Popisky oblastí" (key L). The
// model carries the areas texture (fixtures/sample_areas.png, three patches facing the default view, in the colours of `calloutArgs.areas`), so the anchors
// can really be computed in the worker. Never in a quiz: `QuizWithoutCallouts` has them remembered and gets none.
const CALLOUTS_KEY = 'mish.viewer.callouts';
const calloutModel = [
  {
    id: 'sample',
    url: 'fixtures/sample_model.glb',
    main: true,
    textures: [{ id: 'areas', url: 'fixtures/sample_areas.png' }],
  },
];

// The shown texture is the areas texture, so its named areas are the ones offered (and called out).
const calloutArgs = {
  models: calloutModel,
  activeTextureId: 'areas',
  // Three patches on the side the default camera looks at (scripts/make-fixture.mjs); the middle one has a long name.
  areas: [
    { textureId: 'areas', color: '#d22d40', label: 'Levá oblast' },
    { textureId: 'areas', color: '#2d6fd2', label: 'Střední oblast s dlouhým názvem' },
    { textureId: 'areas', color: '#2da84a', label: 'Pravá oblast' },
  ] satisfies ViewerArea[],
  modelName: undefined,
};

/** The remembered choice must not leak between stories (the preview iframe keeps its localStorage). */
const forgetCallouts = () => {
  window.localStorage.removeItem(CALLOUTS_KEY);
  return () => window.localStorage.removeItem(CALLOUTS_KEY);
};

async function switchCalloutsOn(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
    timeout: 30_000,
  });
  const toggle = page.getByRole('button', { name: 'Popisky oblastí' });
  await expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await userEvent.click(toggle);
  await expect(toggle.getAttribute('aria-pressed')).toBe('true');
  // The anchors come from the worker once the model is drawn; the patches face the default view, no turning needed.
  await waitFor(() => expect(canvasElement.querySelectorAll('[data-area-key]').length).toBeGreaterThan(0), {
    timeout: 30_000,
  });
  toggle.blur();
}

/**
 * The labels where they stay: the dots are those of the view at rest (#453). Until then they move from frame to frame,
 * and a chip on the way may be cut short at an edge. A moved chip can still be drawn at its old place for a frame (under
 * reduced motion every change is a very short transition), so their places are checked until they hold.
 */
async function calloutsAtRest(canvasElement: HTMLElement) {
  const layer = within(canvasElement).getByTestId('area-callouts');
  await waitFor(() => expect(layer).toHaveAttribute('data-settled', 'true'), { timeout: 15_000 });
}

/** The chip of each callout (the callout's root is a box of no size at the point). */
const chipsOf = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-area-key] > span:last-child')];

/** #302: the chips lie inside `bounds` and none overlaps another. */
async function expectChipsApart(root: ParentNode, bounds: DOMRect) {
  const boxes = chipsOf(root).map((chip) => chip.getBoundingClientRect());
  for (const box of boxes) {
    await expect(box.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
    await expect(box.right).toBeLessThanOrEqual(bounds.right + 0.5);
    await expect(box.top).toBeGreaterThanOrEqual(bounds.top - 0.5);
    await expect(box.bottom).toBeLessThanOrEqual(bounds.bottom + 0.5);
  }
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1)) {
      const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      await expect(apart, `chips apart: ${JSON.stringify([a, b])}`).toBe(true);
    }
}

/**
 * #454: every chip outside the model (`data-outside`) has exactly one slanted line in the layer, from the centre of its
 * dot to the middle of the chip's edge facing the dot, and it has no vertical line of its own; a chip next to its dot
 * has no slanted line. Returns how many chips are outside.
 */
async function expectLeaders(layer: HTMLElement): Promise<number> {
  const origin = layer.getBoundingClientRect();
  const roots = [...layer.querySelectorAll<HTMLElement>('[data-area-key]')];
  const lines = [...layer.querySelectorAll<SVGLineElement>('svg line[data-leader]')];
  const outside = roots.filter((root) => root.dataset['outside']);
  await expect(lines).toHaveLength(outside.length);
  for (const root of outside) {
    const line = lines.find((l) => l.dataset['leader'] === root.dataset['areaKey'])!;
    await expect(line).toBeTruthy();
    const dot = root.firstElementChild!.getBoundingClientRect();
    const at = (name: string) => Number(line.getAttribute(name));
    await expect(Math.abs(origin.left + at('x1') - (dot.left + dot.width / 2))).toBeLessThanOrEqual(1);
    await expect(Math.abs(origin.top + at('y1') - (dot.top + dot.height / 2))).toBeLessThanOrEqual(1);
    const chip = root.lastElementChild!.getBoundingClientRect();
    const x2 = origin.left + at('x2');
    const y2 = origin.top + at('y2');
    const onEdge =
      Math.min(Math.abs(x2 - chip.left), Math.abs(x2 - chip.right)) <= 1.5 ||
      Math.min(Math.abs(y2 - chip.top), Math.abs(y2 - chip.bottom)) <= 1.5;
    await expect(onEdge, `the line of ${root.dataset['areaKey']} ends on its chip's edge`).toBe(true);
    const atChip = x2 >= chip.left - 1.5 && x2 <= chip.right + 1.5 && y2 >= chip.top - 1.5 && y2 <= chip.bottom + 1.5;
    await expect(atChip, `the line of ${root.dataset['areaKey']} ends at its chip`).toBe(true);
    // Point and chip only: the StageCallout is rendered without its vertical line.
    await expect(root.children.length, 'no vertical line').toBe(2);
    await expect(getComputedStyle(line).pointerEvents, 'the line takes no pointer input').toBe('none');
  }
  return outside.length;
}

/** "Popisky oblastí" (#286, #302): point, short line and name chip of the areas on the model, hidden from assistive technology. */
export const AreaCallouts: Story = {
  tags: ['webgl-render'],
  beforeEach: forgetCallouts,
  args: { ...calloutArgs, areaCallouts: true },
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    const layer = within(canvasElement).getByTestId('area-callouts');
    await expect(layer.getAttribute('aria-hidden')).toBe('true');
    await waitFor(() => expect(layer.querySelectorAll('[data-area-key]')).toHaveLength(3));
    await calloutsAtRest(canvasElement);
    await waitFor(async () => {
      // Wide enough, a name stays on one line (all chips are as high as the shortest one) and is not cut short.
      const chips = chipsOf(layer);
      const lowest = Math.min(...chips.map((chip) => chip.offsetHeight));
      for (const chip of chips) {
        await expect(chip.offsetHeight).toBe(lowest);
        await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth);
      }
      // Each point has one short vertical line, no longer than a chip stack allows – or (#454, at rest) its chip is
      // outside the model and a slanted line of the layer runs from the point to it (AreaCalloutsOutside).
      await expectLeaders(layer);
      for (const root of layer.querySelectorAll<HTMLElement>('[data-area-key]:not([data-outside])')) {
        const line = root.children[1] as HTMLElement;
        await expect(line.getBoundingClientRect().width).toBeLessThanOrEqual(4);
        await expect(line.getBoundingClientRect().height).toBeLessThanOrEqual(150);
      }
      await expectChipsApart(layer, layer.getBoundingClientRect());
    });
    // A click on a label selects the area like the list: the title says it.
    await userEvent.click(within(layer).getByText('Levá oblast'));
    await waitFor(() => expect(within(canvasElement).getByText('Vybraná oblast: Levá oblast')).toBeTruthy());
  },
};

/** The same on the smallest phone (320 px): chips stay inside the square model, nothing scrolls sideways. */
export const AreaCalloutsNarrow: Story = {
  tags: ['webgl-render', 'viewport-320'],
  beforeEach: forgetCallouts,
  args: { ...calloutArgs, areaCallouts: true },
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    await calloutsAtRest(canvasElement);
    const stage = canvasElement.querySelector('[data-tip-bounds]')!;
    await waitFor(() => expectChipsApart(canvasElement, stage.getBoundingClientRect()));
  },
};

/**
 * #453: each dot sits in the middle of the visible part of its area, from any view. The same sphere with
 * fixtures/sample_bands.png: a cap around the north pole, a ring around the equator (no single anchor faces every
 * view) and an area split into two patches on opposite sides. The test-runner (tag `dot-inside`, .storybook/test-runner.ts)
 * turns the model to several views and checks on a screenshot of the canvas, once the dots are those of the area-ID
 * pass for that view (`data-settled`), that the pixels around every dot have its area's colour; the screenshots are kept
 * in dist/dot-inside/.
 */
export const AreaCalloutsDotInside: Story = {
  tags: ['webgl-render', 'dot-inside'],
  beforeEach: forgetCallouts,
  args: {
    models: [
      {
        id: 'sample',
        url: 'fixtures/sample_model.glb',
        main: true,
        textures: [{ id: 'bands', url: 'fixtures/sample_bands.png' }],
      },
    ],
    activeTextureId: 'bands',
    areas: [
      { textureId: 'bands', color: '#d22d40', label: 'Severní čepička' },
      { textureId: 'bands', color: '#2d6fd2', label: 'Rovník' },
      { textureId: 'bands', color: '#2da84a', label: 'Jižní dvojice' },
    ] satisfies ViewerArea[],
    modelName: undefined,
    areaCallouts: true,
  },
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    await waitFor(
      () =>
        expect(canvasElement.querySelector('[data-testid="area-callouts"]')!.getAttribute('data-settled')).toBe('true'),
      { timeout: 15_000 },
    );
  },
};

const bandsArgs = {
  models: [
    {
      id: 'sample',
      url: 'fixtures/sample_model.glb',
      main: true,
      textures: [{ id: 'bands', url: 'fixtures/sample_bands.png' }],
    },
  ],
  activeTextureId: 'bands',
  areas: [
    { textureId: 'bands', color: '#d22d40', label: 'Severní čepička' },
    { textureId: 'bands', color: '#2d6fd2', label: 'Rovník' },
    { textureId: 'bands', color: '#2da84a', label: 'Jižní dvojice' },
  ] satisfies ViewerArea[],
  modelName: undefined,
  areaCallouts: true,
};

/** Waits until the dots and the layout are those of the area-ID pass of the view on screen (#453, #454). */
async function waitSettled(canvasElement: HTMLElement) {
  await waitFor(
    () =>
      expect(canvasElement.querySelector('[data-testid="area-callouts"]')!.getAttribute('data-settled')).toBe('true'),
    { timeout: 15_000 },
  );
}

/**
 * #454: at rest the labels go outside the model's outline where they fit, each joined to its dot by a straight slanted
 * line. The sphere of AreaCalloutsDotInside on a wide stage: there is room beside it. The play checks that at least one
 * label is outside and the lines (from the dot's centre to the chip's near edge); the test-runner (tag
 * `callouts-outside`, .storybook/test-runner.ts) checks on a screenshot from three views that no chip outside covers
 * the model, and keeps the screenshots in dist/callouts-outside/.
 */
export const AreaCalloutsOutside: Story = {
  tags: ['webgl-render', 'callouts-outside'],
  beforeEach: forgetCallouts,
  args: bandsArgs,
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    await waitSettled(canvasElement);
    const layer = within(canvasElement).getByTestId('area-callouts');
    await waitFor(async () => expect(await expectLeaders(layer)).toBeGreaterThan(0));
    await expectChipsApart(layer, layer.getBoundingClientRect());
  },
};

/**
 * #454 on the smallest phone (320 px): the square model leaves little room around it, so labels that do not fit
 * outside stay next to their dots (a vertical line); whichever way, the lines are right and nothing scrolls sideways.
 */
export const AreaCalloutsOutsidePhone: Story = {
  tags: ['webgl-render', 'callouts-outside', 'viewport-320'],
  beforeEach: forgetCallouts,
  args: bandsArgs,
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    await waitSettled(canvasElement);
    const layer = within(canvasElement).getByTestId('area-callouts');
    await waitFor(() => expectLeaders(layer));
    await expectChipsApart(layer, layer.getBoundingClientRect());
  },
};

/** #451: moves a callout's chip to centre on `at` (a forced worst case); what is on top there? */
function chipOver(callout: HTMLElement, at: { x: number; y: number }) {
  const chip = () => callout.lastElementChild!.getBoundingClientRect();
  const [x, y] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(callout.style.transform)!.slice(1).map(Number);
  const before = chip();
  callout.style.transform = `translate(${x! + at.x - (before.left + before.width / 2)}px, ${y! + at.y - (before.top + before.height / 2)}px)`;
  const after = chip();
  const covered = after.left <= at.x && at.x <= after.right && after.top <= at.y && at.y <= after.bottom;
  return { covered, top: document.elementFromPoint(at.x, at.y) };
}

/**
 * #451: the camera panel, the view cube and the rail are painted above the labels and keep their clicks. The layout
 * keeps the chips clear of them where it can (unit and jsdom tests: this fixture's chips never come near them), so the
 * worst cases are forced here: the selected chip (raised among the chips) moved right over "Přiblížit", another chip
 * over the panel's own padding. The topmost element there is the panel's.
 */
export const AreaCalloutsUnderControls: Story = {
  tags: ['webgl-render'],
  beforeEach: forgetCallouts,
  args: { ...calloutArgs, areaCallouts: true },
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    const zoomIn = page.getByRole('button', { name: 'Přiblížit' });
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-area-key]').length).toBeGreaterThan(1), {
      timeout: 30_000,
    });
    const [selected, other] = [...canvasElement.querySelectorAll<HTMLElement>('[data-area-key]')];
    await userEvent.click(selected!.lastElementChild!);
    await waitFor(() => expect(selected!.hasAttribute('data-selected')).toBe(true));
    // The hit tests: the selected chip right over the button, another over the panel's padding (next to its corner).
    const button = zoomIn.getBoundingClientRect();
    const overButton = chipOver(selected!, { x: button.left + button.width / 2, y: button.top + button.height / 2 });
    await expect(overButton.covered).toBe(true);
    await expect(overButton.top !== null && zoomIn.contains(overButton.top)).toBe(true);
    const panel = canvasElement.querySelector('[data-camera-panel]')!;
    const corner = panel.getBoundingClientRect();
    const overPadding = chipOver(other!, { x: corner.left + 3, y: corner.top + 3 });
    await expect(overPadding.covered).toBe(true);
    await expect(overPadding.top !== null && panel.contains(overPadding.top)).toBe(true);
  },
};

/**
 * #452: the control help is behind "?" at the end of the camera panel's bar (no paragraph under the scene). Opened, its
 * panel is painted above the area labels – a label moved right under it is covered, and the help keeps its text – and
 * it lies in the page, where its height is capped to the window (in the fullscreen root only in full screen). The labels toggle shows its state as a filled button. The test-runner runs axe with
 * the help open.
 */
export const ControlHelpAboveCallouts: Story = {
  tags: ['webgl-render'],
  beforeEach: forgetCallouts,
  args: { ...calloutArgs, areaCallouts: true },
  play: async ({ canvasElement }) => {
    await switchCalloutsOn(canvasElement);
    const page = within(canvasElement);
    const toggle = page.getByRole('button', { name: 'Popisky oblastí' });
    // Pressed: filled navy with a white icon, not the outlined look of the off state.
    await expect(getComputedStyle(toggle).backgroundColor).not.toBe(getComputedStyle(toggle).color);
    await expect(getComputedStyle(toggle).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    const help = page.getByRole('button', { name: 'Nápověda k ovládání' });
    await expect(help.closest('[data-callout-obstacle]')).not.toBeNull();
    // The help text is no paragraph under the scene: only the canvas's description, clipped to nothing.
    const canvas = canvasElement.querySelector('canvas[role="application"]')!;
    const description = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    await expect(description.textContent).toContain('Šipky otáčejí modelem');
    await expect(getComputedStyle(description).clipPath).toBe('inset(50%)');
    await userEvent.click(help);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    const panel = await openedPanel(help);
    await expect(panel.textContent).toContain('Popisky oblastí');
    await expect(panel.closest('[data-fullscreen-root]')).toBeNull();
    // A label moved under the middle of the panel: the topmost element there is still the panel.
    const box = panel.getBoundingClientRect();
    const callout = canvasElement.querySelector<HTMLElement>('[data-area-key]')!;
    const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const over = chipOver(callout, at);
    await expect(over.covered).toBe(true);
    await expect(over.top !== null && panel.contains(over.top)).toBe(true);
  },
};

/** #452 on a phone with the camera panel open (DEVCR m1): the help opens above the whole panel and covers none of it. */
export const ControlHelpPhonePanelOpen: Story = {
  tags: ['webgl-render', 'viewport-393'],
  beforeEach: forgetCallouts,
  args: { ...calloutArgs, areaCallouts: true },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    const help = page.getByRole('button', { name: 'Nápověda k ovládání' });
    await userEvent.click(help);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = (await openedPanel(help)).getBoundingClientRect();
    const covered = [...canvasElement.querySelectorAll<HTMLElement>('[data-camera-panel] button')]
      .filter((button) => {
        const b = button.getBoundingClientRect();
        return box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom;
      })
      .map((b) => b.getAttribute('aria-label'));
    await expect(covered).toEqual([]);
    // Whole in the window: what does not fit above the bar scrolls inside.
    await expect(box.top).toBeGreaterThanOrEqual(0);
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.right).toBeLessThanOrEqual(window.innerWidth);
  },
};

/**
 * #452 QA D1: the open help stays open while the page scrolls (WCAG 1.4.13) and stays by "?" – React Aria's popover
 * used to close on any scroll, even the one that brings a focused "?" into view.
 */
export const ControlHelpStaysOnScroll: Story = {
  tags: ['webgl-render'],
  beforeEach: () => {
    const spacer = document.createElement('div');
    spacer.style.blockSize = '200vh';
    document.body.append(spacer);
    return () => {
      spacer.remove();
      window.scrollTo(0, 0);
    };
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    // The layout settles once the model is drawn (the help is measured against "?" after that).
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    const help = page.getByRole('button', { name: 'Nápověda k ovládání' });
    // Into view first, as before any real press: the click hovers it, which opens the help, and only then focuses it.
    // Outside the window the help would be placed for a "?" that the focus then scrolls, and stay there.
    help.scrollIntoView({ block: 'center' });
    await userEvent.click(help);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    const panel = await openedPanel(help);
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    // Beside "?" (placed at its start, the panel's rows meeting the button's), however far React Aria had to shift it
    // to keep it in the window; still there a few frames after a scroll of the page.
    const beside = () => {
      const p = panel.getBoundingClientRect();
      const h = help.getBoundingClientRect();
      return { left: p.right <= h.left + 1, rows: p.top <= h.bottom && p.bottom >= h.top };
    };
    await waitFor(() => expect(beside()).toEqual({ left: true, rows: true }));
    const y = window.scrollY;
    window.scrollBy(0, 40);
    await frames();
    await expect(window.scrollY).toBeGreaterThan(y);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.isConnected).toBe(true);
    await waitFor(() => expect(beside()).toEqual({ left: true, rows: true }));
  },
};

/**
 * #452 QA D2: the folded camera bar (controls, fullscreen, "?") fits the stage on the narrowest phones: every button
 * lies inside the stage, and focusing one never scrolls the stage (`overflow: hidden`) sideways – which also moved
 * the open help away from "?".
 */
async function expectBarInsideStage(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  await page.findByRole('application');
  const stage = canvasElement.querySelector<HTMLElement>('[data-tip-bounds]')!;
  const bar = page.getByRole('group', { name: 'Ovládání modelu' });
  const buttons = within(bar).getAllByRole('button');
  await expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
    'Zobrazit ovládání modelu',
    'Celá obrazovka',
    'Nápověda k ovládání',
  ]);
  const box = stage.getBoundingClientRect();
  for (const button of buttons) {
    const b = button.getBoundingClientRect();
    await expect({
      name: button.getAttribute('aria-label'),
      left: b.left >= box.left - 0.5,
      right: b.right <= box.right + 0.5,
    }).toEqual({
      name: button.getAttribute('aria-label'),
      left: true,
      right: true,
    });
    // Its content inside it too (no word running over the next button).
    await expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    button.focus();
    await expect(stage.scrollLeft).toBe(0);
  }
  await expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth);
  (document.activeElement as HTMLElement | null)?.blur();
}

/** #452 QA D2 at 320 px (cs). */
export const ControlBarFits320: Story = {
  tags: ['viewport-320'],
  play: async ({ canvasElement }) => expectBarInsideStage(canvasElement),
};

/** #720: a stage narrower than the buttons in a row (a viewer inside a page at 320 px): they wrap. */
export const ControlBarNarrowStage: Story = {
  tags: ['viewport-320'],
  play: async ({ canvasElement }) => {
    canvasElement.style.maxInlineSize = '13rem';
    try {
      await expectBarInsideStage(canvasElement);
    } finally {
      canvasElement.style.maxInlineSize = '';
    }
  },
};

/** #452 QA D2 at 360 px (cs). */
export const ControlBarFits360: Story = {
  tags: ['viewport-360'],
  play: async ({ canvasElement }) => expectBarInsideStage(canvasElement),
};

/** #452 QA D2 at 320 px in the pseudo-locale (longer texts, as a stand-in for any translation). */
export const ControlBarFits320Pseudo: Story = {
  tags: ['viewport-320'],
  globals: { locale: 'pseudo' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await page.findByRole('application');
    const stage = canvasElement.querySelector<HTMLElement>('[data-tip-bounds]')!;
    const box = stage.getBoundingClientRect();
    const buttons = within(canvasElement.querySelector<HTMLElement>('[data-camera-panel]')!).getAllByRole('button');
    await expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      const b = button.getBoundingClientRect();
      await expect([b.left >= box.left - 0.5, b.right <= box.right + 0.5]).toEqual([true, true]);
      await expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
      button.focus();
      await expect(stage.scrollLeft).toBe(0);
    }
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** A quiz gets no callouts, remembered on or not – no button, no labels (MOD-024): a label would name the answer. */
export const QuizWithoutCallouts: Story = {
  tags: ['webgl-render'],
  beforeEach: () => {
    window.localStorage.setItem(CALLOUTS_KEY, '1');
    return () => window.localStorage.removeItem(CALLOUTS_KEY);
  },
  args: {
    ...calloutArgs,
    mode: 'quiz',
    areas: letterAreas,
    highlightedArea: letterAreas[1]!,
    modelName: undefined,
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await expect(within(canvasElement).queryByRole('button', { name: 'Popisky oblastí' })).toBeNull();
    await expect(canvasElement.querySelector('[data-area-key]')).toBeNull();
    await expect(canvasElement.textContent).not.toContain('Horní polokoule');
  },
};

/** #668: the panel is closed on a narrower screen, its one button opens it; without WebGL its content just lies there. */
async function openPanel(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  const toggle = () => canvasElement.querySelector<HTMLElement>('[data-panel-toggle] button');
  await waitFor(() => expect(toggle() ?? page.queryByRole('listbox')).not.toBeNull());
  const button = toggle();
  if (!button) return;
  const closed = () => button.getAttribute('aria-expanded') !== 'true';
  if (closed()) await userEvent.click(button);
  // On a wide stage it opens by itself once the stage is measured: a press that came just after that has closed it.
  if (closed()) await userEvent.click(button);
  await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'));
}

// VUI, #668: the panel "Textura a oblasti" and the appearance panel on the left edge of the stage, the view cube in
// its top right corner. The test-runner runs axe on each of them in both modes, checks 320 px and the cube's caption.

const textures = [
  { id: null, label: 'Původní vzhled' },
  { id: 'areas', label: 'Oblasti' },
];

/** A host with a texture switch (models detail): the viewer's texture choice, controlled by the host's state. */
function WithTextureSwitch(args: ExploreViewerProps) {
  const [active, setActive] = useState<string | null>(null);
  return <ModelViewer {...args} textures={textures} activeTextureId={active} onTextureChange={setActive} />;
}

/**
 * The textures chosen in the panel over the model. The sample GLB carries its texture inside and has no main texture
 * (#617): its own look comes first and offers every area; choosing "Oblasti" offers that texture's areas.
 */
export const TextureChoice: Story = {
  tags: ['webgl-render'],
  render: (args) => <WithTextureSwitch {...(args as ExploreViewerProps)} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await openPanel(canvasElement);
    await expect(page.getByRole('radio', { name: 'Původní vzhled' })).toBeChecked();
    await userEvent.click(page.getByRole('radio', { name: 'Oblasti (3)' }));
    await expect(page.getByRole('radio', { name: 'Oblasti (3)' })).toBeChecked();
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Horní polokoule',
      'Rovník',
      'Dolní polokoule',
    ]);
    // The list of areas stays inside the stage (which clips).
    const stage = canvasElement.querySelector('[data-tip-bounds]')!.getBoundingClientRect();
    await expect(
      page.getByRole('listbox', { name: 'Oblasti modelu' }).getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(stage.bottom);
  },
};

/** #668: a long list in a window lower than the stage; the test-runner walks it with real keys (`area-keys`). */
export const AreaListLowWindow: Story = {
  tags: ['webgl-render', 'viewport-low', 'area-keys'],
  args: {
    areas: Array.from({ length: 12 }, (_, i) => ({
      textureId: 'areas',
      color: `#${(0x102030 + i * 0x0a0b0c).toString(16)}`,
      label: `Oblast číslo ${i + 1}`,
    })),
  },
  play: async ({ canvasElement }) => {
    await openPanel(canvasElement);
  },
};

/** "Vzhled" opened from its own toggle on the left, below the panel of textures and areas – never over it. */
export const AppearanceOpen: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Zobrazit vzhled' }));
    const panel = page.getByRole('group', { name: 'Vzhled scény' });
    await expect(panel).toBeVisible();
    const areasPanel = page.getByTestId('specimen-panel').getBoundingClientRect();
    await expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(areasPanel.bottom);
    // Leave the focus, so the runner sees the toggle's tooltip like every other.
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** The view cube turns with the camera: a face flies the camera to look from that axis. */
export const ViewCube: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    // The faces drive the scene's camera operations, which exist once the model is on screen.
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await openCube(canvasElement);
    const cube = page.getByTestId('view-cube');
    const before = cube.style.getPropertyValue('--cube-turn');
    page.getByRole('button', { name: 'Pohled z +Y' }).click();
    await waitFor(() => expect(cube.style.getPropertyValue('--cube-turn')).not.toBe(before), { timeout: 5000 });
  },
};

/**
 * The face that looks at the camera (the one labelled, #287). #290: not what a pointer finds in the middle of the cube –
 * in the oblique default view that is the edge area of +Z and −X.
 */
function frontFace(canvasElement: HTMLElement): string | null {
  return canvasElement.querySelector('[data-axis][data-facing]')?.getAttribute('aria-label') ?? null;
}

/** #302: the cube starts folded to its orientation icon at every width; this opens it, as a tap does. */
async function openCube(canvasElement: HTMLElement) {
  const toggle = within(canvasElement).queryByRole('button', { name: 'Zobrazit kostku pohledů' });
  if (!toggle) return;
  await userEvent.click(toggle);
  toggle.blur();
  // Opened, the toggle shrinks from the 2.5rem icon to a 24 px corner button. In the test-runner (a real pointer resting
  // over the cube) Chromium sometimes still laid it out at 40 px right after the click – the DOM already open, the
  // style one frame behind. A person cannot click within that frame: wait for it.
  await waitFor(() => expect(toggle.getBoundingClientRect().width).toBeLessThanOrEqual(25));
}

/**
 * #280, #287: the cube's block (cube, "Výchozí pohled", toggle) lies clear of the other controls of the stage – the
 * comboboxes, the appearance toggle and the camera panel – and its two buttons are whole: nothing covers them. #302: no
 * arrows. Folded, the block is the icon alone.
 */
async function expectCubeApart(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
  const block = cube.getBoundingClientRect();
  const others = [
    page.queryByTestId('specimen-panel'),
    page.queryByRole('button', { name: /^(Zobrazit|Skrýt) vzhled$/ }),
    // The group of the camera panel has no box on a phone: its buttons do.
    ...canvasElement.querySelectorAll<HTMLElement>('[data-camera-panel] button'),
  ];
  for (const other of others) {
    if (!other) continue;
    const r = other.getBoundingClientRect();
    const apart = r.right <= block.left || r.left >= block.right || r.bottom <= block.top || r.top >= block.bottom;
    const name = other.getAttribute('aria-label') ?? other.getAttribute('data-testid');
    await expect(apart, `the cube block and "${name}"`).toBe(true);
  }
  if (cube.getAttribute('data-open') === 'false') {
    // The orientation icon, about 2.5rem.
    await expect(Math.max(block.width, block.height)).toBeLessThanOrEqual(41);
    return;
  }
  // #287: one compact block, smaller than the 136 px of #280.
  await expect(Math.max(block.width, block.height)).toBeLessThanOrEqual(97);
  for (const name of ['Výchozí pohled', 'Skrýt kostku pohledů']) {
    await expectWhole(within(cube).getByRole('button', { name }));
  }
  await expect(cube.querySelector('[data-arrow]')).toBeNull();
}

/** #287: the labelled faces – only the one that looks at the camera. */
const facing = (canvasElement: HTMLElement) =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-axis][data-facing]')].map((face) => face.dataset.axis);

/**
 * #302: the cube starts folded (the orientation icon, no arrows anywhere in the DOM); opened, a face flies the camera
 * there and only the face in front is labelled, level on the screen.
 */
export const ViewCubeFolded: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
    await expect(cube).toHaveAttribute('data-open', 'false');
    await expectCubeApart(canvasElement);
    await openCube(canvasElement);
    await expect(cube.querySelector('[data-arrow]')).toBeNull();
    // The default 3/4 view: +Z is the only label shown.
    await expect(facing(canvasElement)).toEqual(['+z']);
    await expectCubeApart(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Pohled z +X' }));
    await waitFor(() => expect(frontFace(canvasElement)).toBe('Pohled z +X'), { timeout: 10_000 });
    await waitFor(() => expect(facing(canvasElement)).toEqual(['+x']), { timeout: 10_000 });
    await expectCubeApart(canvasElement);
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** #287: "Výchozí pohled" at the cube flies the camera back to the default 3/4 view, where +Z is in front. */
export const ViewCubeReset: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await openCube(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Pohled z +X' }));
    await waitFor(() => expect(frontFace(canvasElement)).toBe('Pohled z +X'), { timeout: 10_000 });
    await userEvent.click(page.getByRole('button', { name: 'Výchozí pohled' }));
    await waitFor(() => expect(frontFace(canvasElement)).toBe('Pohled z +Z'), { timeout: 10_000 });
    await expect(facing(canvasElement)).toEqual(['+z']);
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * #290: all 26 views – faces, edges, corners. One tab stop; the arrow keys move between the views, Enter flies the
 * camera there and the view looked from is highlighted on every part of the cube that presses it.
 */
export const ViewCubeEdges: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await openCube(canvasElement);
    const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
    const views = [...cube.querySelectorAll<HTMLButtonElement>('button[data-view]')];
    await expect(views).toHaveLength(26);
    await expect(views.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    page.getByRole('button', { name: 'Pohled z +Z' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(document.activeElement?.getAttribute('aria-label')).toBe('Pohled z +X +Z');
    await userEvent.keyboard('{Enter}');
    const current = () => cube.querySelector('button[aria-current="true"]')?.getAttribute('data-view');
    await waitFor(() => expect(current()).toBe('+x+z'), { timeout: 10_000 });
    // The same edge is drawn on the +X face too: a pointer-only copy, lit together with the button.
    await expect(cube.querySelectorAll('[data-view="+x+z"][data-current]')).toHaveLength(2);
    // The block is whole in the oblique default view and also in a corner view, where the cube reaches far into it.
    await expectCubeApart(canvasElement);
    cube.querySelector<HTMLButtonElement>('button[data-view="+x+z"]')!.focus();
    await userEvent.keyboard('{ArrowUp}{Enter}');
    await waitFor(() => expect(current()).toBe('+x+y+z'), { timeout: 10_000 });
    await expectCubeApart(canvasElement);
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * #290: with the model's orientation (front +Z, up +Y; no host passes it before #296) the cube names the views by their
 * Latin directions beside the axis, and the face in front shows its abbreviation.
 */
export const ViewCubeLatin: Story = {
  tags: ['webgl-render'],
  args: { orientation: { front: '+z', up: '+y' } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    await openCube(canvasElement);
    await expect(page.getByRole('button', { name: 'Pohled: Anterior, Ant (+Z)' })).toBeInTheDocument();
    await expect(page.getByRole('button', { name: 'Pohled: Cranioanterior (+Y +Z)' })).toBeInTheDocument();
    await expect(canvasElement.querySelector<HTMLElement>('[data-axis][data-facing]')?.textContent).toBe('Ant');
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * Phone (393 px): the two buttons of the panel and "Vzhled" below the model and – #287 – the cube folded to its 2.5rem
 * orientation icon in the model's top right corner; a tap opens it.
 */
export const Phone: Story = {
  tags: ['webgl-render', 'viewport-393'],
  render: (args) => <WithTextureSwitch {...(args as ExploreViewerProps)} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const model = (await page.findByRole('application')).getBoundingClientRect();
    const textureButton = page.getByRole('button', { name: /Textura a oblasti$/ }).getBoundingClientRect();
    await expect(textureButton.top).toBeGreaterThanOrEqual(model.bottom - 1);
    const group = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
    await expect(page.getByRole('button', { name: 'Zobrazit kostku pohledů' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const icon = group.getBoundingClientRect();
    await expect(icon.top).toBeGreaterThanOrEqual(model.top - 1);
    await expect(icon.right).toBeLessThanOrEqual(model.right + 1);
    await expectCubeApart(canvasElement);
    await openCube(canvasElement);
    const cube = group.getBoundingClientRect();
    await expect(cube.top).toBeGreaterThanOrEqual(model.top - 1);
    await expect(cube.right).toBeLessThanOrEqual(model.right + 1);
    await expectCubeApart(canvasElement);
  },
};

/** #287, 320 px: the folded cube is the icon alone; opened, the block (96 px) still leaves most of the model free. */
export const PhoneCube320: Story = {
  tags: ['webgl-render', 'viewport-320'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const model = (await page.findByRole('application')).getBoundingClientRect();
    await expectCubeApart(canvasElement);
    await openCube(canvasElement);
    const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' }).getBoundingClientRect();
    // Opened by the user, the 96 px block is a third of a 286 px model's width but an eighth of its area at most, in its
    // top right corner (the open cube is a choice; by default it is the icon).
    await expect(Math.max(cube.width, cube.height)).toBeLessThanOrEqual(97);
    await expect((cube.width * cube.height) / (model.width * model.height)).toBeLessThanOrEqual(1 / 8);
    await expect(cube.right).toBeLessThanOrEqual(model.right + 1);
    await expect(cube.top).toBeGreaterThanOrEqual(model.top - 1);
    await expectCubeApart(canvasElement);
  },
};

/**
 * Every control of the open "Vzhled" panel can be reached and is not covered (VUI R2, DEVCR M1/M2, WCAG 2.4.11):
 * scrolled into view inside its panel, the middle and the four corners of each hit the control itself.
 */
async function expectAppearanceUnobscured(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  const panel = page.getByRole('group', { name: 'Vzhled scény' });
  const fields = [
    page.getByLabelText('Průhlednost zvýraznění'),
    page.getByLabelText('Pozadí'),
    page.getByLabelText('Barva pozadí'),
    panel.querySelector('output')!,
  ];
  for (const field of fields) {
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r = field.getBoundingClientRect();
    const points = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 3, r.top + 3],
      [r.right - 3, r.top + 3],
      [r.left + 3, r.bottom - 3],
      [r.right - 3, r.bottom - 3],
    ] as const;
    for (const [x, y] of points) {
      const hit = document.elementFromPoint(x, y);
      await expect(hit && field.contains(hit), `${field.tagName} at ${Math.round(x)},${Math.round(y)}`).toBe(true);
    }
  }
  // Nothing of the panel only reachable by scrolling sideways (320 px, WCAG 1.4.10).
  await expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
}

/** The middle and the four corners of `element` hit the element itself: nothing lies over it. */
async function expectWhole(element: HTMLElement) {
  const r = element.getBoundingClientRect();
  const points = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + 2, r.top + 2],
    [r.right - 2, r.top + 2],
    [r.left + 2, r.bottom - 2],
    [r.right - 2, r.bottom - 2],
  ] as const;
  for (const [x, y] of points) {
    const hit = document.elementFromPoint(x, y);
    const name = element.getAttribute('aria-label') ?? element.tagName;
    // What lies there instead, named, so a failure says what covers the element.
    const covering = hit?.closest('[aria-label]');
    const box = covering?.getBoundingClientRect();
    const over = `${covering?.getAttribute('aria-label') ?? hit?.tagName ?? 'nothing'}${box ? ` ${Math.round(box.left)}..${Math.round(box.right)} × ${Math.round(box.top)}..${Math.round(box.bottom)}` : ''}`;
    await expect(hit && element.contains(hit), `${name} at ${Math.round(x)},${Math.round(y)} (hit: ${over})`).toBe(
      true,
    );
  }
}

/**
 * Narrow layout with "Vzhled" open: the panel starts below the view cube, and the caption of a focused face is shown
 * above the panel (DEVCR R2 m2) – the caption is the only visible name of a face turned away.
 */
async function expectCubeClear(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
  const panel = page.getByRole('group', { name: 'Vzhled scény' });
  await expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(cube.getBoundingClientRect().bottom);
  page.getByRole('button', { name: 'Pohled z −Z' }).focus();
  const caption = cube.querySelector<HTMLElement>('[data-tooltip]')!;
  await waitFor(() => expect(caption.hidden).toBe(false));
  // The caption takes no pointer input (it lets drags through); only for this hit test.
  caption.style.pointerEvents = 'auto';
  try {
    await expectWhole(caption);
  } finally {
    caption.style.pointerEvents = '';
    page.getByRole('button', { name: 'Pohled z −Z' }).blur();
  }
}

/** Opens "Vzhled" with the colour background (its longest content), with a texture chosen in the panel first. */
async function openAppearance(canvasElement: HTMLElement) {
  const page = within(canvasElement);
  await openPanel(canvasElement);
  await userEvent.click(page.getByRole('radio', { name: 'Oblasti (3)' }));
  await userEvent.click(page.getByRole('button', { name: 'Zobrazit vzhled' }));
  await userEvent.selectOptions(page.getByLabelText('Pozadí'), 'color');
}

/**
 * 640 px (1280 px at 200 % zoom), the desktop layout: the rail (the panel's button, "Vzhled") and the opened camera panel
 * share the stage's width. The rail ends above the panel and is painted above it (DEVCR M1).
 */
export const AppearanceBesideCameraPanel: Story = {
  tags: ['webgl-render', 'viewport-640'],
  render: (args) => <WithTextureSwitch {...(args as ExploreViewerProps)} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    // #280: the camera panel starts closed; opened, it is one pad and the cube's block stays above it.
    await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    await expect(page.getByRole('button', { name: 'Skrýt ovládání modelu' })).toBeVisible();
    await openCube(canvasElement);
    await openAppearance(canvasElement);
    await expectAppearanceUnobscured(canvasElement);
    await expectCubeApart(canvasElement);
    for (const name of ['Oddálit', 'Otočit nahoru', 'Přiblížit', 'Zaměřit oblast', 'Celá obrazovka']) {
      const button = page.getByRole('button', { name });
      // The stage is taller than this window (450 px): the page scrolls to what lies under its edge.
      button.scrollIntoView({ block: 'nearest' });
      await expectWhole(button);
    }
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * #280 (DEVCR m1): fullscreen in a low window (800 × 320). The cube's block and the opened camera panel just fit one
 * above the other, so the cube's caption is shown beside the cube: it covers no button of the panel.
 */
export const LowFullscreenCaption: Story = {
  tags: ['webgl-render', 'viewport-low'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Celá obrazovka' }));
    await waitFor(() => expect(canvasElement.querySelector('[data-fullscreen-root][data-fullscreen]')).not.toBeNull());
    try {
      await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
      await openCube(canvasElement);
      await expectCubeApart(canvasElement);
      const stage = canvasElement.querySelector('[data-tip-bounds]')!.getBoundingClientRect();
      const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
      const caption = cube.querySelector<HTMLElement>('[data-tooltip]')!;
      const buttons = [
        ...canvasElement.querySelectorAll<HTMLElement>('[data-testid="camera-pad"] button'),
        page.getByRole('button', { name: 'Skrýt ovládání modelu' }),
        page.getByRole('button', { name: 'Ukončit celou obrazovku' }),
      ];
      await expect(buttons.length).toBe(11);
      // The longest captions: a face with its key, and a corner (the nearest to the panel).
      for (const control of cube.querySelectorAll<HTMLElement>('[data-axis="-x"], [data-view="-x-y+z"]')) {
        control.focus();
        await waitFor(() => expect(caption).toBeVisible());
        const c = caption.getBoundingClientRect();
        await expect(c.left).toBeGreaterThanOrEqual(stage.left);
        await expect(c.bottom).toBeLessThanOrEqual(stage.bottom);
        for (const button of buttons) {
          const b = button.getBoundingClientRect();
          const apart = c.right <= b.left || c.left >= b.right || c.bottom <= b.top || c.top >= b.bottom;
          await expect(
            apart,
            `the caption "${caption.textContent}" lies over ${button.getAttribute('aria-label')}`,
          ).toBe(true);
        }
      }
      await userEvent.click(page.getByRole('button', { name: 'Skrýt ovládání modelu' }));
    } finally {
      await userEvent.click(page.getByRole('button', { name: 'Ukončit celou obrazovku' }));
      await waitFor(() => expect(canvasElement.querySelector('[data-fullscreen-root][data-fullscreen]')).toBeNull());
    }
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** 320 px: the open panel is as wide as the model; in fullscreen it ends above the bar below it (DEVCR M2, M1). */
export const AppearancePhone320: Story = {
  tags: ['webgl-render', 'viewport-320'],
  render: (args) => <WithTextureSwitch {...(args as ExploreViewerProps)} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    // #302: folded by default; opened, the panel still starts below the whole block.
    await openCube(canvasElement);
    await openAppearance(canvasElement);
    await expectAppearanceUnobscured(canvasElement);
    const model = (await page.findByRole('application')).getBoundingClientRect();
    const panel = page.getByRole('group', { name: 'Vzhled scény' }).getBoundingClientRect();
    await expect(panel.width).toBeGreaterThanOrEqual(model.width - 2 * 8 - 1);
    await expectCubeClear(canvasElement);
    // The fields and the focused face scrolled the page: the cube is hit-tested where it is on screen.
    window.scrollTo(0, 0);
    await expectCubeApart(canvasElement);
    // Fullscreen on the phone (here the refused request's fallback: the play's click is not a user gesture), with the
    // camera panel opened too: "Vzhled" ends above the bar, whose buttons stay whole (DEVCR R2 m1).
    await userEvent.click(page.getByRole('button', { name: 'Celá obrazovka' }));
    await waitFor(() => expect(canvasElement.querySelector('[data-fullscreen-root][data-fullscreen]')).not.toBeNull());
    try {
      await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
      await expectAppearanceUnobscured(canvasElement);
      for (const name of ['Skrýt ovládání modelu', 'Ukončit celou obrazovku']) {
        await expectWhole(page.getByRole('button', { name }));
      }
      await expectCubeClear(canvasElement);
      await expectCubeApart(canvasElement);
      await userEvent.click(page.getByRole('button', { name: 'Skrýt ovládání modelu' }));
    } finally {
      // Always back out of the fallback: it makes the rest of the page inert, which would hide a failure above behind
      // the runner's own checks.
      await userEvent.click(page.getByRole('button', { name: 'Ukončit celou obrazovku' }));
      await waitFor(() => expect(canvasElement.querySelector('[data-fullscreen-root][data-fullscreen]')).toBeNull());
    }
    (document.activeElement as HTMLElement | null)?.blur();
  },
};
