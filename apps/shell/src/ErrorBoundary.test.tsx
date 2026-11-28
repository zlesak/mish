// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppError } from './AppError';
import { ErrorBoundary } from './ErrorBoundary';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
afterEach(() => vi.restoreAllMocks());

function Broken(): never {
  throw new Error('render failed');
}

describe('shell error boundaries', () => {
  it('the top-level boundary replaces a failing shell with the catalog error page, never a blank page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <I18nextProvider i18n={i18n}>
        <ErrorBoundary name="shell" fallback={<AppError />}>
          <Broken />
        </ErrorBoundary>
      </I18nextProvider>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t('error.title', { ns: 'shell' }));
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('error.text', { ns: 'shell' }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('/');
    await vi.waitFor(() => expect(document.title).toBe(`${i18n.t('error.title', { ns: 'shell' })} – MISH`));
  });

  it('renders the children while nothing fails', () => {
    render(
      <ErrorBoundary name="x" fallback={<p>fallback</p>}>
        <p>content</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('content')).toBeTruthy();
  });
});
