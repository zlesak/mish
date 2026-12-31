// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppError } from '../src/AppError';
import { ErrorBoundary } from '../src/ErrorBoundary';
import * as rum from '../src/observability/rum';
import { LANGUAGE_KEY } from '../src/prefs/storage';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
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

  it('#993: 500 with the short code of a failed API request (Problem instance = X-Request-Id), #64', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const requestId = '0000aaaa-1111-4222-8333-444455556666';
    top({ status: 500, code: 'INTERNAL_ERROR', instance: requestId });
    expect((await screen.findByText('0000-AAAA')).tagName).toBe('CODE');
    expect(screen.getByText(i18n.t('fault.code', { ns: 'common' }), { exact: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('fault.copy', { ns: 'common' }) })).toBeTruthy();
  });

  it.each([
    ['an ended session', { status: 401, instance: '0000aaaa-1111-4222-8333-444455556666' }],
    ["a gateway's answer without a request id", { status: 502 }],
    ['free text in instance', { status: 500, instance: 'jan.novak@example.invalid' }],
  ])('shows no code for %s', async (_, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    top(error);
    // The card has arrived: the picture and the code of a fault come together.
    await vi.waitFor(() => expect(document.querySelector('svg')).not.toBeNull());
    expect(screen.queryByRole('code')).toBeNull();
    expect(document.querySelector('code')).toBeNull();
  });

  it('#667: the crash page needs no translations: it shows its own texts, the same as the catalogue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const language of ['cs', 'en'] as const) {
      await i18n.changeLanguage(language);
      localStorage.setItem(LANGUAGE_KEY, language);
      const view = render(
        <ErrorBoundary name="shell" fallback={(caught) => <AppError error={caught} />}>
          <Broken error={{ status: 500, instance: '0000aaaa-1111-4222-8333-444455556666' }} />
        </ErrorBoundary>,
      );
      const t = (key: string) => i18n.t(`shell:${key}`);
      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading.textContent).toBe(t('error.title'));
      expect(document.activeElement).toBe(heading);
      await vi.waitFor(() => expect(document.querySelector('code')).not.toBeNull());
      expect(screen.getByRole('alert').textContent).toContain(t('error.text'));
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('common:fault.code'));
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('common:fault.hint'));
      expect(screen.getByRole('button', { name: t('error.retry') })).toBeTruthy();
      expect(screen.getByRole('button', { name: i18n.t('common:fault.copy') })).toBeTruthy();
      expect(screen.getByRole('link').textContent).toBe(t('error.home'));
      expect(document.title).toBe(`MISH – ${t('error.title')}`);
      expect(screen.queryByRole('banner')).toBeNull();
      view.unmount();
    }
    localStorage.clear();
    await i18n.changeLanguage('cs');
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
