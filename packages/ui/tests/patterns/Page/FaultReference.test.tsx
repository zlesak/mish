// @vitest-environment jsdom
// #993: the code of a fault, only where the administrator can find it, and what the copy button copies.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { faultOf, FaultReference } from '../../../src/patterns/Page/FaultReference';

const ID = '3f9ac21b-7d44-4c0e-9a51-0d2b8e6f1a77';
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('faultOf', () => {
  it.each([400, 403, 404, 410, 500, 503])('a %s the API answered has the first eight characters as code', (status) => {
    expect(faultOf({ status, instance: ID })).toEqual({ code: '3F9A-C21B', requestId: ID, status });
  });

  it.each([
    ['nothing', undefined],
    ['no request id (the gateway, no answer)', { status: 502 }],
    ['an ended session', { status: 401, instance: ID }],
    ['a rate limit', { status: 429, instance: ID }],
    ['free text in instance', { status: 500, instance: 'jan.novak@example.invalid' }],
    ['a crash', new Error('x')],
  ])('%s has none', (_, error) => {
    expect(faultOf(error)).toBeUndefined();
  });
});

describe('the code of a fault', () => {
  const show = () =>
    render(
      <I18nextProvider i18n={i18n}>
        <FaultReference error={{ status: 404, instance: ID }} />
      </I18nextProvider>,
    );
  const press = () => fireEvent.click(screen.getByRole('button', { name: i18n.t('common:fault.copy') }));

  it('copies the code, the whole id, the answer, the time and the address without its query, and says so', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, onLine: true });
    window.history.replaceState(null, '', '/chapters/c1?code=SECRET#x');
    show();
    expect(screen.getByText('3F9A-C21B').tagName).toBe('CODE');
    press();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(i18n.t('common:fault.copied')));
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toContain('3F9A-C21B');
    expect(copied).toContain(ID);
    expect(copied).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(copied).toContain('/chapters/c1');
    expect(copied).not.toContain('SECRET');
    vi.unstubAllGlobals();
  });

  it('copies the same text for content that does not exist and content that may not be opened', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, onLine: true });
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const status of [403, 404]) {
      render(
        <I18nextProvider i18n={i18n}>
          <FaultReference error={{ status, instance: ID }} />
        </I18nextProvider>,
      );
      press();
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(i18n.t('common:fault.copied')));
      cleanup();
    }
    vi.useRealTimers();
    const [forbidden, missing] = writeText.mock.calls.map(([text]) => text);
    expect(forbidden).toBe(missing);
    expect(forbidden).not.toContain(i18n.t('common:fault.answer'));
    vi.unstubAllGlobals();
  });

  it('copies the state of a failure of the server', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, onLine: true });
    render(
      <I18nextProvider i18n={i18n}>
        <FaultReference error={{ status: 503, instance: ID }} />
      </I18nextProvider>,
    );
    press();
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]![0]).toContain(`${i18n.t('common:fault.answer')}: 503`);
    vi.unstubAllGlobals();
  });

  it('says to write the code down when the browser refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => Promise.reject(new Error('no')) } });
    show();
    press();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(i18n.t('common:fault.copyFailed')));
    vi.unstubAllGlobals();
  });
});
