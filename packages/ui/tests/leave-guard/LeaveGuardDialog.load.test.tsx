// #527: the leave question whose code does not arrive is a message with a retry; closing it is "stay".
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

it('keeps the page and lets the author stay', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const i18n = await createI18n({ language: 'cs' });
  const onStay = vi.fn();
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
        onStay={onStay}
        onLeave={() => undefined}
      />
    </I18nextProvider>,
  );
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('my text')).toBeDefined();
  await userEvent.setup().click(screen.getByRole('button', { name: i18n.t('common:lazyFailed.close') }));
  expect(onStay).toHaveBeenCalledOnce();
});
