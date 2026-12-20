import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { areaCombobox, chooseArea, chosenOption, offeredAreaNames } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ViewerController } from '../../src/scene/ViewerController';
import { ModelViewer } from '../../src/react/ModelViewer';

// M3-6: quiz mode – areas by letters only (#41, R50) and the correct area of a result (#40).

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

// The key and the CSV names are canaries: whatever a host passes as `label` must never reach the page in letters mode.
const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'KANAREK-1 Hlavice', letter: 'A' },
  { textureId: 'mask', color: '#00ff00', label: 'KANAREK-2 Krček', letter: 'B' },
  { textureId: 'mask', color: '#0000ff', label: 'KANAREK-3 bez písmene' },
];

/** Everything a user or a screen reader could get from the page: text, attribute values, accessible names. */
function everythingOnPage(root: HTMLElement): string {
  const parts: string[] = [root.textContent ?? ''];
  for (const element of root.querySelectorAll('*')) {
    for (const attribute of element.getAttributeNames()) parts.push(attribute, element.getAttribute(attribute) ?? '');
  }
  for (const button of screen.queryAllByRole('button')) parts.push(button.getAttribute('aria-label') ?? '');
  return parts.join('\n');
}

const statusTexts = () => screen.getAllByRole('status').map((s) => s.textContent);

const quiz = (props: Partial<React.ComponentProps<typeof ModelViewer>> = {}) => (
  <ModelViewer
    models={[]}
    activeModelId={null}
    areas={areas}
    areaLabels="letters"
    detectWebGL2={() => false}
    {...props}
  />
);

describe('M3-6: areaLabels="letters" (#41)', () => {
  it('no CSV label appears in the DOM, any attribute or the accessible tree, selected or not', async () => {
    const user = userEvent.setup();
    const { container } = await renderWithI18n(quiz());
    expect(everythingOnPage(container)).not.toContain('KANAREK');

    await chooseArea(user, 'Oblast A');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
    // The search does not match hidden labels either: typing a name finds nothing.
    await user.type(areaCombobox(), 'Hlavice');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('the same with a running scene (aria-label, announcements, live regions)', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    const { container } = await renderWithI18n(
      quiz({ detectWebGL2: () => true, correctArea: { textureId: 'mask', color: '#00ff00' } }),
    );
    await screen.findByRole('application');
    await chooseArea(user, 'Oblast B');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('the combobox offers options named by letters only; areas without a letter are not offered', async () => {
    const user = userEvent.setup();
    await renderWithI18n(quiz());
    expect(await offeredAreaNames(user)).toEqual(['Oblast A', 'Oblast B']);
    expect(chosenOption()).toBeNull();
  });

  it('selects an area with the keyboard alone, announces "Vybraná oblast: B" and reports the area', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(quiz({ onAreaSelect }));

    await user.tab();
    expect(document.activeElement).toBe(areaCombobox());
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    expect((areaCombobox() as HTMLInputElement).value).toBe('Oblast B');
    expect(statusTexts()).toContain('Vybraná oblast: B');
    expect(onAreaSelect).toHaveBeenCalledWith(areas[1]);
  });

  it('a host that controls the selection gets the letter in the title, not the label', async () => {
    const user = userEvent.setup();
    await renderWithI18n(quiz({ highlightedArea: areas[0]! }));
    expect(statusTexts()).toContain('Vybraná oblast: A');
    await user.click(areaCombobox());
    expect(chosenOption()).toBe('Oblast A');
  });

  it('a highlighted area without a letter is not announced by its label (letters mode)', async () => {
    const { container } = await renderWithI18n(quiz({ highlightedArea: areas[2]! }));
    expect(statusTexts().join('|')).not.toContain('KANAREK');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('areaList="hidden": no list of the viewer (the host has its own control), the selection is still announced', async () => {
    const { container } = await renderWithI18n(quiz({ areaList: 'hidden', highlightedArea: areas[1]! }));
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' })).toBeNull();
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(statusTexts()).toContain('Vybraná oblast: B');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('areaList="hidden" with a running scene: no list either', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    await renderWithI18n(quiz({ detectWebGL2: () => true, areaList: 'hidden' }));
    await screen.findByRole('application');
    expect(screen.queryByRole('combobox', { name: 'Oblasti modelu' })).toBeNull();
  });

  it('letter areas without any `label` (what the quiz adapter passes) work: offered, selected, announced', async () => {
    const user = userEvent.setup();
    const lettersOnly: ViewerArea[] = [
      { textureId: 'mask', color: '#ff0000', letter: 'A' },
      { textureId: 'mask', color: '#00ff00', letter: 'B' },
    ];
    await renderWithI18n(quiz({ areas: lettersOnly }));
    await chooseArea(user, 'Oblast B');
    expect(statusTexts()).toContain('Vybraná oblast: B');
  });

  it('names mode (default) is unchanged: names are shown', async () => {
    const user = userEvent.setup();
    await renderWithI18n(<ModelViewer models={[]} activeModelId={null} areas={areas} detectWebGL2={() => false} />);
    expect(await offeredAreaNames(user)).toContain('KANAREK-1 Hlavice');
  });
});

describe('M3-6: correctArea (#40)', () => {
  it('names the correct area in words under the scene, by its letter in letters mode', async () => {
    await renderWithI18n(quiz({ correctArea: { textureId: 'mask', color: '#00ff00' } }));
    expect(screen.getByTestId('correct-area').textContent).toBe('Správná oblast: B');
    expect(everythingOnPage(document.body)).not.toContain('KANAREK');
  });

  it('shows nothing about a correct area the host did not pass (no key held by the viewer)', async () => {
    await renderWithI18n(quiz());
    expect(screen.queryByTestId('correct-area')).toBeNull();
  });

  it('hands the correct area to the scene for outlining, also when the student selected nothing', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', { status: 200 })),
    );
    const apply = vi.spyOn(ViewerController.prototype, 'applyMaskToMainTexture').mockResolvedValue(undefined);
    const correctArea = { textureId: 'mask', color: '#00ff00' };
    await renderWithI18n(
      quiz({
        models: [{ id: 'femur', url: '/api/models/femur/files/f1' }],
        activeModelId: 'femur',
        detectWebGL2: () => true,
        correctArea,
      }),
    );
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(apply).toHaveBeenCalledWith('femur', null, null, undefined, correctArea);
    apply.mockRestore();
  });

  // #286 / MOD-024: area callouts name the areas – in a quiz that is the answer. Whatever the host passes and the student
  // stored, the viewer draws no callout, computes no anchors (the worker is never asked) and offers neither button nor key.
  describe('#286 callouts never reach a quiz', () => {
    const STORAGE = 'mish.viewer.callouts';
    afterEach(() => window.localStorage.removeItem(STORAGE));

    async function runningQuiz(props: Partial<React.ComponentProps<typeof ModelViewer>>) {
      window.localStorage.setItem(STORAGE, '1');
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
      vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', { status: 200 })),
      );
      const posted: unknown[] = [];
      vi.stubGlobal(
        'Worker',
        class {
          onmessage: unknown = null;
          onerror: unknown = null;
          postMessage(message: unknown) {
            posted.push(message);
          }
          terminate() {}
        },
      );
      const anchors = vi.spyOn(ViewerController.prototype, 'computeAreaAnchors');
      const tracking = vi.spyOn(ViewerController.prototype, 'setCallouts');
      const result = await renderWithI18n(
        quiz({
          models: [{ id: 'femur', url: '/api/models/femur/files/f1' }],
          activeModelId: 'femur',
          detectWebGL2: () => true,
          areaCallouts: true,
          ...props,
        }),
      );
      // The model is really drawn: anchors would be possible now.
      await waitFor(() => expect(result.container.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ...result, posted, anchors, tracking };
    }

    const noCallouts = (run: Awaited<ReturnType<typeof runningQuiz>>) => {
      expect(screen.queryByRole('button', { name: /popisk/i })).toBeNull();
      expect(screen.queryByTestId('area-callouts')).toBeNull();
      expect(document.querySelector('[data-area-key]')).toBeNull();
      expect(run.anchors).not.toHaveBeenCalled();
      expect(run.tracking).not.toHaveBeenCalled();
      // The worker got no request at all, anchors or otherwise.
      expect(run.posted.filter((m) => (m as { kind?: string } | null)?.kind === 'anchors')).toEqual([]);
    };

    it('letters mode with areaCallouts: no layer, no button, no key, no anchor request; the canary name is nowhere', async () => {
      const run = await runningQuiz({});
      noCallouts(run);
      const canvas = screen.getByRole('application');
      expect(canvas.getAttribute('aria-keyshortcuts')?.split(' ')).not.toContain('L');
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      noCallouts(run);
      expect(window.localStorage.getItem(STORAGE)).toBe('1');
      expect(everythingOnPage(run.container)).not.toContain('KANAREK-1');
    });

    it("the canary label of an area (S1 canary style) never appears when the scene shows the question's texture", async () => {
      const canary: ViewerArea[] = [{ textureId: 'mask', color: '#ff0000', label: 'KANAREK-POPISEK', letter: 'A' }];
      const run = await runningQuiz({ areas: canary, highlightOn: 'shown' });
      noCallouts(run);
      expect(everythingOnPage(run.container)).not.toContain('KANAREK-POPISEK');
    });

    it('the same on a model detail would offer them: the guard is the quiz modes, not the test setup', async () => {
      const run = await runningQuiz({ areaLabels: 'names', activeTextureId: undefined });
      expect(screen.getByRole('button', { name: 'Popisky oblastí' })).toBeTruthy();
      run.anchors.mockRestore();
      run.tracking.mockRestore();
    });
  });
});
