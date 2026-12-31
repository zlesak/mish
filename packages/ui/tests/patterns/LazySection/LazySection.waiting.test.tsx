// A dialog whose code takes long says so after a moment and can be given up.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { LazySection } from '../../../src/patterns/LazySection/LazySection';
import { lazyRetry } from '../../../src/patterns/LazySection/lazyRetry';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});

const Never = lazyRetry(() => new Promise<{ default: () => null }>(() => undefined));
const view = (props: { onClose?: () => void; floating?: boolean }) =>
  render(
    <I18nextProvider i18n={i18n}>
      <LazySection {...props} fallback={null}>
        <Never />
      </LazySection>
    </I18nextProvider>,
  );
const loading = () => screen.getByRole('status');
const after = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe('a dialog that is slow to arrive', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // Until then nothing is there to see or to make room for (toasts stack over what is anchored).
  it('says that it is loading only once that takes long', () => {
    view({ onClose: () => undefined });
    after(499);
    expect(loading().textContent).toBe('');
    expect(loading().className).not.toContain('floating');
    after(1);
    expect(loading().textContent).toBe(i18n.t('common:lazyLoading'));
    expect(loading().className).toContain('floating');
  });
  it('is over the page, where an open dialog does not make it inert', () => {
    view({ onClose: () => undefined });
    expect(loading().closest('[data-react-aria-top-layer]')?.parentElement).toBe(document.body);
  });

  it('is given up with Escape, which nothing else gets', () => {
    const onClose = vi.fn();
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    view({ onClose });
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(onClose).not.toHaveBeenCalled();
    outer.mockClear();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outer);
  });

  it('that cannot be closed leaves Escape alone', () => {
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    view({ floating: true });
    after(500);
    expect(loading().textContent).toBe(i18n.t('common:lazyLoading'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(outer).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', outer);
  });
});
