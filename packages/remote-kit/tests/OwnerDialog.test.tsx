// @vitest-environment jsdom
// The button, picker and confirmation of "Změnit vlastníka" (#1012) over a given state of the workflow.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { OwnerDialog, type OwnerDialogTexts } from '../src/OwnerDialog';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['common'] });
  await i18n.changeLanguage('cs');
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
}, 60_000);
afterEach(cleanup);

const texts: OwnerDialogTexts = {
  button: 'change',
  title: 'new owner',
  close: 'close',
  search: 'search',
  cancel: 'cancel',
  pick: 'pick',
  list: 'teachers',
  count: (count) => `${count} found`,
  loading: 'loading',
  error: 'no list',
  empty: { title: 'nobody', description: 'try other' },
  hint: 'hint',
  confirmTitle: 'sure?',
  back: 'back',
  changing: 'changing',
  confirm: 'do it',
};

type Props = ComponentProps<typeof OwnerDialog>;
const flow = (over: Record<string, unknown> = {}): Props['flow'] =>
  ({
    step: null,
    now: { ownerId: 't1' },
    picked: null,
    busy: false,
    error: null,
    unsure: '',
    users: { isError: false },
    loading: false,
    offline: false,
    items: [{ id: 't1', label: 'Teacher 1' }],
    teachersRead: undefined,
    isNamed: () => true,
    open: vi.fn(),
    back: vi.fn(),
    close: vi.fn(),
    dismissPicker: vi.fn(),
    choose: vi.fn(),
    searchFor: vi.fn(),
    ...over,
  }) as unknown as Props['flow'];

function show(state: Props['flow'], props: Partial<Props> = {}) {
  const onConfirm = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <OwnerDialog
        flow={state}
        texts={texts}
        variant="quiet"
        problemText={() => 'problem'}
        errorText={() => 'refusal'}
        onConfirm={onConfirm}
        {...props}
      >
        <p>what happens</p>
      </OwnerDialog>
    </I18nextProvider>,
  );
  return { onConfirm, press: (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name })) };
}

describe('OwnerDialog', () => {
  it('its button starts the steps and is where the keyboard returns to', async () => {
    const state = flow();
    show(state);
    const button = screen.getByRole('button', { name: 'change' });
    expect(button.getAttribute('data-opens')).toBe('owner');
    fireEvent.click(button);
    expect(state.open).toHaveBeenCalledOnce();
  });

  it('a choice goes to the workflow, or to what the area puts before it', async () => {
    const onPick = vi.fn();
    const state = flow({ step: 'pick' });
    const { press } = show(state, { onPick });
    await screen.findByRole('dialog');
    press(/Teacher 1/);
    press('pick');
    expect(onPick).toHaveBeenCalledExactlyOnceWith('t1');
    expect(state.choose).not.toHaveBeenCalled();
    cleanup();
    const own = show(state);
    await screen.findByRole('dialog');
    own.press(/Teacher 1/);
    own.press('pick');
    expect(state.choose).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it.each([
    ['loading', { loading: true }, 'loading'],
    ['offline', { offline: true }, 'common:noConnection'],
    ['failed', { users: { isError: true, error: new Error('x') } }, 'problem'],
    ['empty', {}, 'try other'],
  ])('says why there is no list: %s', async (_, over, said) => {
    show(flow({ step: 'pick', items: [], ...over }));
    const text = said.startsWith('common:') ? i18n.t(said) : said;
    expect((await screen.findByRole('dialog')).textContent).toContain(text);
  });

  it('confirms, goes back, and says what is not known and why it was refused', async () => {
    const state = flow({ step: 'confirm', unsure: 'not known', error: new Error('x') });
    const { press, onConfirm } = show(state);
    const dialog = await screen.findByRole('alertdialog', { name: 'sure?' });
    expect(dialog.textContent).toContain('what happens');
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['not known', 'refusal']);
    press('do it');
    expect(onConfirm).toHaveBeenCalledOnce();
    press('back');
    expect(state.back).toHaveBeenCalledOnce();
  });

  it('refused for want of the right, there is only closing', async () => {
    const error = new ApiError({ type: 't', title: 't', status: 403, code: 'NOT_PERMITTED' });
    show(flow({ step: 'confirm', error }));
    await screen.findByRole('alertdialog');
    expect(screen.queryByRole('button', { name: 'do it' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'close' }).length).toBe(2);
  });
});
