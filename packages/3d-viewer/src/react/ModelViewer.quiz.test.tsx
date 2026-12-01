import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../test/i18n';
import type { ViewerArea } from './areas';
import { ViewerController } from '../scene/ViewerController';
import { ModelViewer } from './ModelViewer';

// M3-6: quiz mode – areas by letters only (#41, R50) and the correct area of a result (#40).

vi.mock('../scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../scene/SceneSetup')>();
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

    await user.click(screen.getByRole('button', { name: 'Oblast A' }));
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
    await user.click(screen.getByRole('button', { name: 'Oblast B' }));
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('the list is a group of toggle buttons named by letters only; areas without a letter are not offered', async () => {
    await renderWithI18n(quiz());
    const group = screen.getByRole('group', { name: 'Oblasti modelu' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['A', 'B']);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Oblast A', 'Oblast B']);
    expect(buttons.every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);
  });

  it('selects an area with the keyboard alone, announces "Vybraná oblast: B" and reports the area', async () => {
    const user = userEvent.setup();
    const onAreaSelect = vi.fn();
    await renderWithI18n(quiz({ onAreaSelect }));

    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Oblast B' }));
    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Oblast B' }).getAttribute('aria-pressed')).toBe('true');
    expect(statusTexts()).toContain('Vybraná oblast: B');
    expect(onAreaSelect).toHaveBeenCalledWith(areas[1]);
  });

  it('a host that controls the selection gets the letter in the title, not the label', async () => {
    await renderWithI18n(quiz({ highlightedArea: areas[0]! }));
    expect(statusTexts()).toContain('Vybraná oblast: A');
    expect(screen.getByRole('button', { name: 'Oblast A' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a highlighted area without a letter is not announced by its label (letters mode)', async () => {
    const { container } = await renderWithI18n(quiz({ highlightedArea: areas[2]! }));
    expect(statusTexts().join('|')).not.toContain('KANAREK');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('areaList="hidden": no list of the viewer (the host has its own control), the selection is still announced', async () => {
    const { container } = await renderWithI18n(quiz({ areaList: 'hidden', highlightedArea: areas[1]! }));
    expect(screen.queryByRole('group', { name: 'Oblasti modelu' })).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^Oblast / })).toEqual([]);
    expect(statusTexts()).toContain('Vybraná oblast: B');
    expect(everythingOnPage(container)).not.toContain('KANAREK');
  });

  it('areaList="hidden" with a running scene: no list either', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    await renderWithI18n(quiz({ detectWebGL2: () => true, areaList: 'hidden' }));
    await screen.findByRole('application');
    expect(screen.queryByRole('group', { name: 'Oblasti modelu' })).toBeNull();
  });

  it('letter areas without any `label` (what the quiz adapter passes) work: offered, selected, announced', async () => {
    const user = userEvent.setup();
    const lettersOnly: ViewerArea[] = [
      { textureId: 'mask', color: '#ff0000', letter: 'A' },
      { textureId: 'mask', color: '#00ff00', letter: 'B' },
    ];
    await renderWithI18n(quiz({ areas: lettersOnly }));
    await user.click(screen.getByRole('button', { name: 'Oblast B' }));
    expect(statusTexts()).toContain('Vybraná oblast: B');
  });

  it('names mode (default) is unchanged: names are shown', async () => {
    await renderWithI18n(<ModelViewer models={[]} activeModelId={null} areas={areas} detectWebGL2={() => false} />);
    expect(screen.getByRole('button', { name: 'KANAREK-1 Hlavice' })).toBeTruthy();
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
});
