// #642: the message of a lazy dialog opened from another dialog stays usable over that dialog, which stays open.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { LazySection } from '../../../src/patterns/LazySection/LazySection';
import { lazyRetry } from '../../../src/patterns/LazySection/lazyRetry';
import { Dialog } from '../../../src/primitives/Dialog/Dialog';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});

const Missing = lazyRetry(() =>
  Promise.reject(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' })),
);

function Import({ onOuter }: { onOuter: (open: boolean) => void }) {
  const [picking, setPicking] = useState(false);
  return (
    <>
      <Dialog title="Import" closeLabel="Close import" isOpen onOpenChange={onOuter}>
        <button type="button" onClick={() => setPicking(true)}>
          Choose a model
        </button>
      </Dialog>
      {picking ? (
        <LazySection onClose={() => setPicking(false)} fallback={null}>
          <Missing />
        </LazySection>
      ) : null}
    </>
  );
}

async function open() {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const onOuter = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <Import onOuter={onOuter} />
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Choose a model' }));
  // By role: what the dialog makes inert or hidden is not found.
  const message = await screen.findByRole('alert');
  return { user, message, onOuter };
}

describe('LazySection opened from a dialog', () => {
  it('offers the message with the focus on the retry', async () => {
    const { message } = await open();
    const retry = within(message).getByRole('button', { name: i18n.t('common:lazyFailed.retry') });
    expect(document.activeElement).toBe(retry);
  });

  it.each(['click', 'Escape'])('closes the message alone by %s and returns to what opened it', async (how) => {
    const { user, message, onOuter } = await open();
    if (how === 'click')
      await user.click(within(message).getByRole('button', { name: i18n.t('common:lazyFailed.close') }));
    else await user.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onOuter).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Import' })).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Choose a model' }));
  });
});
