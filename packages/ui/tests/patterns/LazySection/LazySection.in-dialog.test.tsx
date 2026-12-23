// #642: the message of a lazy dialog opened from another dialog stays usable over that dialog, which stays open.
import { fireEvent, render, screen, within } from '@testing-library/react';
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

describe('the keyboard and the message over a dialog', () => {
  it('lies at the start of the body, before the toasts that anchor to it', async () => {
    // The layer outlives a test: made anew, after this test's page is in the body.
    document.querySelector('[data-mish-top-layer]')?.remove();
    const { message } = await open();
    expect(document.body.firstElementChild?.contains(message)).toBe(true);
  });

  it('comes back with Escape, and only the next one closes the message', async () => {
    const { user, message, onOuter } = await open();
    const opener = screen.getByRole('button', { name: 'Choose a model' });
    opener.focus();
    const page = vi.fn();
    window.addEventListener('keydown', page);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(
      within(message).getByRole('button', { name: i18n.t('common:lazyFailed.retry') }),
    );
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(onOuter).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    window.removeEventListener('keydown', page);
    // With the message gone, the key is the dialog's again.
    await user.keyboard('{Escape}');
    expect(onOuter).toHaveBeenCalledWith(false);
  });
});

function Page() {
  const [picking, setPicking] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setPicking(true)}>
        Choose a model
      </button>
      <button type="button">After</button>
      {picking ? (
        <LazySection onClose={() => setPicking(false)} fallback={null}>
          <Missing />
        </LazySection>
      ) : null}
    </>
  );
}

describe('Tab at an end of the message', () => {
  // The browser's own step follows the focus moved on the key: from what opened the dialog, not from the body's start.
  const press = async (button: 'retry' | 'close', shiftKey: boolean) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <I18nextProvider i18n={i18n}>
        <Page />
      </I18nextProvider>,
    );
    const opener = screen.getByRole('button', { name: 'Choose a model' });
    await userEvent.setup().click(opener);
    const message = await screen.findByRole('alert');
    const target = within(message).getByRole('button', { name: i18n.t(`common:lazyFailed.${button}`) });
    target.focus();
    const kept = fireEvent.keyDown(target, { key: 'Tab', shiftKey });
    return { kept, target, opener };
  };

  it('goes on from what opened the dialog', async () => {
    const { kept, opener } = await press('close', false);
    expect(document.activeElement).toBe(opener);
    expect(kept).toBe(true);
  });

  it('goes back to what opened the dialog', async () => {
    const { kept, opener } = await press('retry', true);
    expect(document.activeElement).toBe(opener);
    expect(kept).toBe(false);
  });

  it('stays with the browser between the buttons', async () => {
    const { kept, target } = await press('retry', false);
    expect(document.activeElement).toBe(target);
    expect(kept).toBe(true);
  });
});
