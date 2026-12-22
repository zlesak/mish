// #527: before any load has failed, an error of a lazy part is a bug and goes to the next boundary, as without
// LazySection. A file of its own: a failed load is remembered for the life of the module.
import { Component, type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { FAILURE_EVENT } from '@mish/rum/failure';
import { LazySection } from '../../../src/patterns/LazySection/LazySection';
import { hasLoadFailed, lazyRetry } from '../../../src/patterns/LazySection/lazyRetry';

class Outer extends Component<{ children: ReactNode }, { error?: string }> {
  override state: { error?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  override render() {
    return this.state.error ? <p>outer: {this.state.error}</p> : this.props.children;
  }
}

it.each([
  ['its module throws while it is evaluated', () => Promise.reject(new TypeError('module bug'))],
  [
    'it throws while it renders',
    async () => ({
      default: (): ReactNode => {
        throw new TypeError('render bug');
      },
    }),
  ],
])('leaves a part to the next boundary when %s', async (_, load) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const reported = vi.fn();
  window.addEventListener(FAILURE_EVENT, reported);
  const i18n = await createI18n({ language: 'cs' });
  const Broken = lazyRetry<() => ReactNode>(load);
  render(
    <I18nextProvider i18n={i18n}>
      <Outer>
        <LazySection onClose={() => undefined}>
          <Broken />
        </LazySection>
      </Outer>
    </I18nextProvider>,
  );
  await screen.findByText(/outer: (module|render) bug/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(reported).not.toHaveBeenCalled();
  expect(hasLoadFailed()).toBe(false);
});
