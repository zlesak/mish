// @vitest-environment jsdom
// The end of an attempt in the browser's full screen, which shows one element only: the dialog outside it is not seen.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EndingDialog from '../../src/player/EndingDialog';
import { I18nextProvider } from '@mish/i18n';
import { loadI18n } from '../render';

const doc = document as unknown as Record<string, unknown>;
afterEach(() => {
  cleanup();
  delete doc.fullscreenElement;
  delete doc.exitFullscreen;
});

async function open(fullscreenElement: Element | null) {
  const exit = vi.fn(async () => undefined);
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: fullscreenElement });
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
  const i18n = await loadI18n();
  render(
    <I18nextProvider i18n={i18n}>
      <EndingDialog ending={{ kind: 'expired', resultId: 'r1' }} onResult={vi.fn()} />
    </I18nextProvider>,
  );
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  return exit;
}

describe('the dialog at the end of an attempt (#613)', () => {
  it('leaves the full screen of the model, behind which nobody would see it', async () => {
    expect(await open(document.body)).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing outside full screen', async () => {
    expect(await open(null)).not.toHaveBeenCalled();
  });
});
