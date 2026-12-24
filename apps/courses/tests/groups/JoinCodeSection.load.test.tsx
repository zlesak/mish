// @vitest-environment jsdom
// #665: a new code is shown once, and making it kills the earlier one. The code of its dialog is therefore there before
// the request is sent; when it does not arrive, nothing is sent.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { JoinCodeSection } from '../../src/groups/JoinCodeSection';
import { loadCodeDialog } from '../../src/groups/loadCodeDialog';
import { loadI18n } from '../render';
import { fakeAuth, tokensFor } from '../auth';

vi.mock('../../src/groups/loadCodeDialog', () => ({ loadCodeDialog: vi.fn() }));

const issued = { validFrom: null, validTo: '2027-01-20T22:59:59Z', active: true, created: '2026-12-23T10:00:00Z' };
const fetchSpy = vi.fn(async () => Response.json({ ...issued, code: 'ABCD2345' }, { status: 201 }));

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/date-field');
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  fetchSpy.mockClear();
  vi.mocked(loadCodeDialog).mockReset();
});
afterEach(() => cleanup());

const press = async () => {
  render(
    <I18nextProvider i18n={i18n}>
      <JoinCodeSection
        group={{ id: 'g1', name: 'Anatomie', version: 1, source: 'manual' }}
        onChanged={async () => undefined}
        asking={false}
        onAtStake={() => undefined}
        dropRef={{ current: null }}
      />
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: i18n.t('groups:detail.code.generate') }));
  return user;
};
const real = () => vi.importActual<typeof import('@mish/ui/dialog')>('@mish/ui/dialog');

describe('#665: the code of the dialog comes before the new code', () => {
  it('does not arrive: nothing is sent, the usual message says so, and the next press tries again', async () => {
    vi.mocked(loadCodeDialog).mockRejectedValueOnce(
      Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' }),
    );
    // As a failed lazy part: the shell counts it (`mish:failure`).
    const reported = vi.fn();
    const report = (event: Event) => reported((event as CustomEvent).detail);
    window.addEventListener('mish:failure', report);
    onTestFinished(() => window.removeEventListener('mish:failure', report));
    const user = await press();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(i18n.t('groups:detail.code.notLoaded'));
    expect(reported).toHaveBeenCalledExactlyOnceWith({ kind: 'chunk', errorName: 'ChunkLoadError' });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.mocked(loadCodeDialog).mockImplementation(real);
    await user.click(screen.getByRole('button', { name: i18n.t('groups:detail.code.generate') }));
    expect(await screen.findByText('ABCD-2345')).toBeTruthy();
    expect(screen.queryByText(i18n.t('groups:detail.code.notLoaded'))).toBeNull();
  });

  it('is slow: the button shows it is working and nothing is sent until it is there', async () => {
    let arrive!: () => void;
    vi.mocked(loadCodeDialog).mockImplementation(() => new Promise((resolve) => (arrive = () => resolve(real()))));
    await press();
    expect(screen.getByRole('progressbar', { name: i18n.t('groups:detail.code.generatePending') })).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(fetchSpy).not.toHaveBeenCalled();
    await act(async () => arrive());
    expect(await screen.findByText('ABCD-2345')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
