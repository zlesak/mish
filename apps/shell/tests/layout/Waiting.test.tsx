// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { Waiting } from '../../src/layout/PageLoading';

const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
const ui = (of: string) => (
  <I18nextProvider i18n={i18n}>
    <Waiting key={of} label="Načítání" />
  </I18nextProvider>
);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const retry = () => screen.queryByRole('button', { name: i18n.t('common:lazyFailed.retry') });

describe('#756: one wait over two loading pages (the shell’s, then the remote’s)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('counts from the first one when the next takes its place at once', async () => {
    const view = render(ui('shell'));
    await pass(6000);
    view.rerender(ui('remote'));
    await pass(4000);
    expect(retry()).toBeTruthy();
  });

  it('keeps the focus on the reload', async () => {
    const view = render(ui('shell'));
    await pass(10_000);
    retry()!.focus();
    view.rerender(ui('remote'));
    await pass(1);
    expect(document.activeElement).toBe(retry());
  });

  it('starts anew for a wait that began later', async () => {
    render(ui('one')).unmount();
    await pass(6000);
    render(ui('two'));
    await pass(9000);
    expect(retry()).toBeNull();
  });

  it('#764: what arrives while the reload has the focus hands it to the content of the page', async () => {
    const page = (arrived: boolean) => (
      <I18nextProvider i18n={i18n}>
        <main id="main-content" tabIndex={-1}>
          {arrived ? <p>arrived</p> : <Waiting label="Načítání" />}
        </main>
      </I18nextProvider>
    );
    const view = render(page(false));
    await pass(10_000);
    retry()!.focus();
    view.rerender(page(true));
    await pass(1);
    expect(document.activeElement?.id).toBe('main-content');
  });
});
