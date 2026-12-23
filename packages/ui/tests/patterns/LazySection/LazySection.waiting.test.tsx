// A dialog whose code takes long says so after a moment and can be given up.
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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
// The delay before it is seen is CSS (the Loading story checks it in a browser).
describe('a dialog that is slow to arrive', () => {
  it('says that it is loading', () => {
    view({ onClose: () => undefined });
    expect(screen.getByRole('status').textContent).toBe(i18n.t('common:lazyLoading'));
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
    expect(screen.getByRole('status').textContent).toBe(i18n.t('common:lazyLoading'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(outer).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', outer);
  });
});
