// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { StageViewerProps } from '@mish/3d-viewer';
import { HeroStage } from '../../src/landing/HeroStage';
import { heroStage, POSTER_SIZE } from '../../src/landing/stage';

// #295: the stage of the landing page. The viewer is a stub that counts how often its module was loaded and lets the test
// play its callbacks; the gate is replaced to fire when the test says (stageGate.test.ts covers the gate itself).
const viewer = vi.hoisted(() => ({ loads: 0, props: undefined as StageViewerProps | undefined }));
vi.mock('@mish/3d-viewer', () => {
  viewer.loads += 1;
  return {
    StageViewer: (props: StageViewerProps) => {
      viewer.props = props;
      return <div data-testid="viewer" />;
    },
  };
});
const gate = vi.hoisted(() => ({ go: undefined as (() => void) | undefined, watching: 0 }));
vi.mock('../../src/landing/stageGate', () => ({
  watchStage: (_element: Element, go: () => void) => {
    gate.go = go;
    gate.watching += 1;
    return () => undefined;
  },
}));

let i18n: I18n;
const stage = heroStage!;
const media = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
});
beforeEach(() => {
  viewer.props = undefined;
  gate.go = undefined;
  gate.watching = 0;
  media(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mount = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <HeroStage stage={stage} hint="Táhněte a otáčejte" />
    </I18nextProvider>,
  );
/** The labels of the live model (the poster's own callouts sit inside its SVG). */
const live = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-visible]')].filter((element) => !element.closest('svg'));
const root = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-stage]')!;
const arm = async () => {
  await act(async () => gate.go!());
  await waitFor(() => expect(viewer.props).toBeDefined());
};

describe('HeroStage (#295)', () => {
  // First on purpose: the module is imported once per file, so this must run before any test that opens the gate.
  it('does not load the viewer until the gate lets it: the module is not even imported', async () => {
    mount();
    expect(gate.watching).toBe(1);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(viewer.loads).toBe(0);
    expect(viewer.props).toBeUndefined();
  });

  it('is decorative: aria-hidden as a whole, nothing on it can take focus', async () => {
    const { container } = mount();
    expect(root(container).getAttribute('aria-hidden')).toBe('true');
    await arm();
    expect(container.querySelectorAll('a, button, input, select, textarea, [tabindex]')).toHaveLength(0);
  });

  it('first shows the poster with the three area names from the catalog on it, and the hint', () => {
    const { container } = mount();
    expect(root(container).dataset['stage']).toBe('poster');
    const image = container.querySelector('img')!;
    expect(image.getAttribute('src')).toBe(stage.poster);
    expect(image.getAttribute('alt')).toBe('');
    const names = [...container.querySelectorAll('svg foreignObject span:last-child')].map((chip) => chip.textContent);
    expect(names).toEqual(['Vnější okraj', 'Horní plocha', 'Vnitřní okraj']);
    expect(screen.queryByText('Táhněte a otáčejte')).not.toBeNull();
  });

  it('puts the labels on the poster at the registry points (SVG attributes, no inline style: CSP of the pre-render)', () => {
    const { container } = mount();
    expect(container.querySelector('[style]')).toBeNull();
    const points = [...container.querySelectorAll('svg foreignObject')].map((o) => [
      parseFloat(o.getAttribute('x')!),
      parseFloat(o.getAttribute('y')!),
    ]);
    expect(points).toEqual(
      stage.labels.map((label) => [
        parseFloat(((label.poster.x / POSTER_SIZE.width) * 100).toFixed(2)),
        parseFloat(((label.poster.y / POSTER_SIZE.height) * 100).toFixed(2)),
      ]),
    );
  });

  it('after the gate it loads the viewer with the registry model, and swaps the poster when its first frame is drawn', async () => {
    const { container } = mount();
    await arm();
    expect(viewer.loads).toBe(1);
    expect(viewer.props!.model).toEqual({ url: stage.model, textureUrl: stage.texture });
    expect(viewer.props!.view).toEqual(stage.view);
    expect(root(container).dataset['stage']).toBe('poster');
    await act(async () => viewer.props!.onReady!());
    expect(root(container).dataset['stage']).toBe('live');
  });

  it('turns by itself at the registry pace; with reduced motion it does not', async () => {
    mount();
    await arm();
    expect(viewer.props!.secondsPerTurn).toBe(stage.secondsPerTurn);
    cleanup();
    viewer.props = undefined;
    media(true);
    mount();
    await arm();
    expect(viewer.props!.secondsPerTurn).toBeNull();
  });

  it('the live labels follow the projected points and hide when a point turns away', async () => {
    const { container } = mount();
    await arm();
    const label = (name: string) =>
      screen.getAllByText(name, { selector: 'span' }).find((chip) => !chip.closest('svg'))!.parentElement!;
    expect(label('Horní plocha').dataset['visible']).toBe('false');
    act(() => {
      viewer.props!.onProject!(
        new Map([
          [stage.labels[0]!.id, { x: 0.25, y: 0.5, visible: true }],
          [stage.labels[1]!.id, { x: 0.8, y: 0.2, visible: false }],
        ]),
      );
    });
    const [outer, top] = [label('Vnější okraj'), label('Horní plocha')];
    expect([outer.style.left, outer.style.top, outer.dataset['visible']]).toEqual(['25%', '50%', 'true']);
    expect([top.style.left, top.style.top, top.dataset['visible']]).toEqual(['80%', '20%', 'false']);
    expect(live(container)).toHaveLength(stage.labels.length);
  });

  it('a failure keeps the poster, shows no message and only logs at debug level', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = mount();
    await arm();
    await act(async () => viewer.props!.onError!(new Error('boom')));
    expect(root(container).dataset['stage']).toBe('poster');
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(container.querySelector('[role="alert"], [role="status"]')).toBeNull();
    expect(live(container)).toHaveLength(0);
    expect(debug).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
