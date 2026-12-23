// #527: the leave question whose code does not arrive is asked in a plain message; staying is the default.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { LeaveGuardDialog } from '../../src/leave-guard/LeaveGuardDialog';

vi.mock('../../src/primitives/Dialog/Dialog', () => ({
  get Dialog(): never {
    throw Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  },
}));

async function view(saveLabel?: string) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await createI18n({ language: 'cs' });
  const answers = { onStay: vi.fn(), onLeave: vi.fn(), onSave: vi.fn() };
  render(
    <I18nextProvider i18n={i18n}>
      <input defaultValue="my text" />
      <LeaveGuardDialog
        isOpen
        title="Leave?"
        text="Unsaved."
        closeLabel="Close"
        stayLabel="Stay"
        leaveLabel="Leave"
        saveLabel={saveLabel}
        {...answers}
      />
    </I18nextProvider>,
  );
  const alert = await screen.findByRole('alert');
  return { alert, answers, i18n };
}

it('asks the question in the message, the focus on staying', async () => {
  const { alert, i18n } = await view();
  expect(alert.textContent).toContain('Leave?');
  expect(alert.textContent).toContain('Unsaved.');
  expect(screen.getByDisplayValue('my text')).toBeDefined();
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
    i18n.t('common:lazyFailed.retry'),
    'Stay',
    'Leave',
  ]);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stay' }));
});

it.each([
  ['Stay', 'onStay'],
  ['Leave', 'onLeave'],
] as const)('%s answers the question', async (name, answer) => {
  const { answers } = await view();
  await userEvent.setup().click(screen.getByRole('button', { name }));
  expect(answers[answer]).toHaveBeenCalledOnce();
});

it('offers to save where the dialog would', async () => {
  const { answers } = await view('Save draft');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Save draft' }));
  expect(answers.onSave).toHaveBeenCalledOnce();
});

it('takes Escape as staying, as the dialog does', async () => {
  const { answers } = await view();
  await userEvent.setup().keyboard('{Escape}');
  expect(answers.onStay).toHaveBeenCalledOnce();
  expect(answers.onLeave).not.toHaveBeenCalled();
});
