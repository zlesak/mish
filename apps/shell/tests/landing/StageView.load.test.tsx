// @vitest-environment jsdom
// The live model of the landing page whose code does not load: the poster stays, the visitor is told nothing, and the
// failure is reported like that of any other lazy part.
import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { schematic } from '../../src/landing/stage';
import { StageView } from '../../src/landing/StageView';

const { arrangeLabels } = vi.hoisted(() => ({ arrangeLabels: vi.fn() }));
vi.mock('../../src/landing/arrangeLabels', async (original) => ({ ...(await original()), arrangeLabels }));
const { reportBoundaryError } = vi.hoisted(() => ({ reportBoundaryError: vi.fn() }));
vi.mock('../../src/observability/rum', () => ({ reportBoundaryError }));
const code = vi.hoisted(() => ({
  asked: 0,
  how: 'missing' as 'missing' | 'half-built' | 'throws',
}));
vi.mock('@mish/3d-viewer', () => {
  code.asked++;
  if (code.how === 'missing') throw new Error('Loading chunk 3 failed.');
  return {
    get StageViewer() {
      if (code.how === 'half-built') throw new ReferenceError("Cannot access 't6' before initialization");
      return () => {
        throw new TypeError('e.x is not a function');
      };
    },
  };
});
const gate = vi.hoisted(() => ({ go: undefined as (() => void) | undefined }));
vi.mock('../../src/landing/stageGate', () => ({
  watchStage: (_element: Element, go: () => void) => {
    gate.go = go;
    return () => undefined;
  },
}));

it('keeps the page and the poster, says there is no live model, and reports the failure', async () => {
  const onUnavailable = vi.fn();
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <p>the page</p>
      <StageView
        source={schematic}
        shot={{ size: 1 }}
        highlight={null}
        paintAll={false}
        labels={[]}
        posterLabels={{ wide: [], narrow: [] }}
        label="model"
        onPick={() => undefined}
        onUnavailable={onUnavailable}
        onLive={() => undefined}
        status={i18n.t('landing:stage.loading')}
      />
    </I18nextProvider>,
  );
  await act(async () => gate.go!());
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(container.textContent).toContain('the page');
  expect(container.querySelector('[role="status"]')?.textContent).toBe(i18n.t('landing:stage.loading'));
  expect(container.querySelector('[data-stage="poster"] img')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(onUnavailable).toHaveBeenCalled();
  expect(reportBoundaryError).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
  expect(debug).toHaveBeenCalledWith(expect.any(String), expect.any(Error));
});

it('pre-renders no loading message and no label that the page has not placed yet', async () => {
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const spec = { id: 'x', text: 'caput femoris', side: 'right' as const };
  const poster = { src: '/poster.webp', width: 390, height: 360, labels: [{ id: 'x', x: 60, y: 20 }] };
  const markup = renderToString(
    <I18nextProvider i18n={i18n}>
      <StageView
        source={{ ...schematic, posters: { wide: poster, narrow: poster } }}
        shot={{ size: 1 }}
        highlight={null}
        paintAll={false}
        labels={[]}
        posterLabels={{ wide: [spec], narrow: [spec] }}
        label="model"
        onPick={() => undefined}
        onUnavailable={() => undefined}
        onLive={() => undefined}
        status={i18n.t('landing:stage.loading')}
      />
    </I18nextProvider>,
  );
  expect(markup).toContain('caput femoris');
  expect(markup).not.toContain('data-visible="true"');
  expect(markup).not.toContain(i18n.t('landing:stage.loading'));
  // WebKit misplaces HTML in an SVG foreignObject, and the content security policy allows no inline style.
  expect(markup).not.toMatch(/foreignObject| style=/);
});

it('puts the labels of the poster at their places once the page runs', async () => {
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const spec = { id: 'x', text: 'caput femoris', side: 'right' as const };
  const poster = { src: '/poster.webp', width: 390, height: 360, labels: [{ id: 'x', x: 60.5, y: 20 }] };
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <StageView
        source={{ ...schematic, posters: { wide: poster, narrow: poster } }}
        shot={{ size: 1 }}
        highlight={null}
        paintAll={false}
        labels={[]}
        posterLabels={{ wide: [spec], narrow: [spec] }}
        label="model"
        onPick={() => undefined}
        onUnavailable={() => undefined}
        onLive={() => undefined}
      />
    </I18nextProvider>,
  );
  const labels = [...container.querySelectorAll<HTMLElement>('[data-poster-label]')];
  expect(labels.map((label) => [label.style.left, label.style.top])).toEqual([
    ['60.5%', '20%'],
    ['60.5%', '20%'],
  ]);
});

it('arranges the labels again when the message over the stage comes, changes or goes', async () => {
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (callback(0), 1));
  const poster = { src: '/poster.webp', width: 390, height: 360, labels: [] };
  const stage = (status: string | null) => (
    <I18nextProvider i18n={i18n}>
      <StageView
        source={{ ...schematic, posters: { wide: poster, narrow: poster } }}
        shot={{ size: 1 }}
        highlight={null}
        paintAll={false}
        labels={[]}
        posterLabels={{ wide: [], narrow: [] }}
        label="model"
        onPick={() => undefined}
        onUnavailable={() => undefined}
        onLive={() => undefined}
        status={status}
      />
    </I18nextProvider>
  );
  const { rerender } = render(stage(null));
  for (const status of ['loading', 'late', null]) {
    arrangeLabels.mockClear();
    rerender(stage(status));
    expect(arrangeLabels, String(status)).toHaveBeenCalled();
  }
});

it('asks for the code again on the next visit of the page, once for each (#879)', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const visit = async () => {
    const view = render(
      <I18nextProvider i18n={i18n}>
        <StageView
          source={schematic}
          shot={{ size: 1 }}
          highlight={null}
          paintAll={false}
          labels={[]}
          posterLabels={{ wide: [], narrow: [] }}
          label="model"
          onPick={() => undefined}
          onUnavailable={() => undefined}
          onLive={() => undefined}
        />
      </I18nextProvider>,
    );
    await act(async () => gate.go!());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    view.unmount();
  };
  await visit();
  const before = code.asked;
  await visit();
  expect(code.asked).toBe(before + 1);
});

it.each(['half-built', 'throws'] as const)(
  'keeps the page and the poster when the viewer is %s (#879)',
  async (how) => {
    vi.resetModules();
    code.how = how;
    const { StageView: Fresh } = await import('../../src/landing/StageView');
    const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onUnavailable = vi.fn();
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <p>the page</p>
        <Fresh
          source={schematic}
          shot={{ size: 1 }}
          highlight={null}
          paintAll={false}
          labels={[]}
          posterLabels={{ wide: [], narrow: [] }}
          label="model"
          onPick={() => undefined}
          onUnavailable={onUnavailable}
          onLive={() => undefined}
        />
      </I18nextProvider>,
    );
    await act(async () => gate.go!());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(container.textContent).toContain('the page');
    expect(container.querySelector('[data-stage="poster"] img')).not.toBeNull();
    expect(onUnavailable).toHaveBeenCalled();
  },
);
