// @vitest-environment jsdom
// The live model of the landing page whose code does not load: the poster stays, the visitor is told nothing, and the
// failure is reported like that of any other lazy part.
import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { standIn } from '../../src/landing/stage';
import { StageView } from '../../src/landing/StageView';

const { reportBoundaryError } = vi.hoisted(() => ({ reportBoundaryError: vi.fn() }));
vi.mock('../../src/observability/rum', () => ({ reportBoundaryError }));
vi.mock('@mish/3d-viewer', () => {
  throw new Error('Loading chunk 3 failed.');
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
  const i18n = await createI18n({ namespaces: ['shell'] });
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <p>the page</p>
      <StageView
        source={standIn}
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
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(onUnavailable).toHaveBeenCalled();
  expect(reportBoundaryError).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
  expect(debug).toHaveBeenCalledWith(expect.any(String), expect.any(Error));
});
