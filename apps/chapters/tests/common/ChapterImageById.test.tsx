// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { loadI18n } from '../render';
import { ChapterImageById } from '../../src/common/ChapterImageById';

const queue = vi.hoisted(() => ({ loadImageBlob: vi.fn() }));
vi.mock('../../src/common/imageQueue', () => queue);

afterEach(cleanup);

describe('CH-033: a chapter image by id', () => {
  it('its blob: URL is revoked when it leaves the page, and a load still running is aborted', async () => {
    const i18n = await loadI18n();
    const revoked: string[] = [];
    URL.createObjectURL = () => 'blob:https://app/img-1';
    URL.revokeObjectURL = (url: string) => void revoked.push(url);
    queue.loadImageBlob.mockResolvedValue(new Blob([new Uint8Array(4)], { type: 'image/png' }));
    const view = render(
      <I18nextProvider i18n={i18n}>
        <ChapterImageById imageId={'a'.repeat(24)} className="x" width={40} height={30} alt="Lebka" />
      </I18nextProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Lebka' }).getAttribute('src')).toBe('blob:https://app/img-1'),
    );
    expect(revoked).toEqual([]);
    view.unmount();
    expect(revoked).toEqual(['blob:https://app/img-1']);
    const signal = queue.loadImageBlob.mock.calls[0]![1] as AbortSignal;
    expect(signal.aborted).toBe(true);
  });
});
