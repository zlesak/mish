// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppError } from '../src/AppError';
import { ErrorBoundary } from '../src/ErrorBoundary';
import * as rum from '../src/observability/rum';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Broken({ error = new Error('render failed') }: { error?: unknown }): never {
  throw error;
}

const top = (error?: unknown) =>
  render(
    <I18nextProvider i18n={i18n}>
      <ErrorBoundary name="shell" fallback={(caught) => <AppError error={caught} />}>
        <Broken error={error} />
      </ErrorBoundary>
    </I18nextProvider>,
  );

describe('shell error boundaries', () => {
  it('the top-level boundary replaces a failing shell with the catalog 500 page, never a blank page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    top();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t('error.title', { ns: 'shell' }));
    expect(screen.getByRole('alert').textContent).toContain(i18n.t('error.text', { ns: 'shell' }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('/');
    expect(screen.getByRole('button', { name: i18n.t('error.retry', { ns: 'shell' }) })).toBeTruthy();
    // A render bug has no request to correlate: no code is shown.
    expect(screen.queryByText(i18n.t('error.code', { ns: 'shell' }), { exact: false })).toBeNull();
    await vi.waitFor(() => expect(document.title).toBe(`MISH – ${i18n.t('error.title', { ns: 'shell' })}`));
  });

  it('500 with the correlation id of a failed API request (Problem instance = X-Request-Id), #64', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const requestId = '0000aaaa-1111-4222-8333-444455556666';
    top({ status: 500, code: 'INTERNAL_ERROR', instance: requestId });
    expect(screen.getByText(requestId).tagName).toBe('CODE');
    expect(screen.getByText(i18n.t('error.code', { ns: 'shell' }), { exact: false })).toBeTruthy();
  });

  it.each([
    ['a 4xx', { status: 404, instance: '0000aaaa-1111-4222-8333-444455556666' }],
    ['free text in instance', { status: 500, instance: 'jan.novak@example.invalid' }],
  ])('shows no code for %s', (_, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    top(error);
    expect(screen.queryByRole('code')).toBeNull();
    expect(document.querySelector('code')).toBeNull();
  });

  it('every caught error goes to RUM as a boundary error (VO-03, FE-07)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const report = vi.spyOn(rum, 'reportBoundaryError');
    const error = new Error('render failed');
    top(error);
    expect(report).toHaveBeenCalledWith(error);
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
