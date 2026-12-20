import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { PAGE_TITLE_ID } from '../../../src/patterns/Page/ids';
import { usePageRetryFocus } from '../../../src/primitives/Notification/usePageRetryFocus';

type View = 'error' | 'pending' | 'shown' | 'gone';

/**
 * A page whose read failed, as a remote renders it: the shell's page template (an `h1` with `PAGE_TITLE_ID`) around the
 * error and its retry; the retry puts the query back to pending (a skeleton), then the page shows the data – a new
 * page template, so a new `h1` – or the error again. `answer` ends the press's refetch as React Query does (promise
 * first, render after); `recover` is a change nobody pressed for.
 */
let answer: (result: { isError: boolean }) => Promise<void> = async () => undefined;
/** The press's refetch fails into a state without a retry: the page is gone (not found, no access). */
let answerGone: () => Promise<void> = async () => undefined;
let recover: () => void = () => undefined;
function Remote() {
  const [view, setView] = useState<View>('error');
  useEffect(() => {
    recover = () => setView('shown');
  });
  const retryFocus = usePageRetryFocus(view === 'shown', view === 'error' || view === 'gone');
  return (
    <main>
      {/* The loaded page is another page template (another component), so React mounts a new h1. */}
      {view === 'shown' ? (
        <h1 key="loaded" id={PAGE_TITLE_ID} tabIndex={-1}>
          Mozek
        </h1>
      ) : view === 'gone' ? (
        <h1 key="gone" id={PAGE_TITLE_ID} tabIndex={-1}>
          Kurz nenalezen
        </h1>
      ) : (
        <h1 key="loading" id={PAGE_TITLE_ID} tabIndex={-1}>
          Kurz se nepodařilo načíst
        </h1>
      )}
      <button type="button">Jinde</button>
      {view === 'error' ? (
        <button
          type="button"
          id={retryFocus.retryId}
          onClick={(event) => {
            const pressed = event.currentTarget;
            retryFocus.arm(
              pressed,
              new Promise<{ isError: boolean }>((resolve) => {
                answer = async (result) => {
                  resolve(result);
                  await Promise.resolve();
                  setView(result.isError ? 'error' : 'shown');
                };
                answerGone = async () => {
                  resolve({ isError: true });
                  await Promise.resolve();
                  setView('gone');
                };
              }),
            );
            setView('pending');
          }}
        >
          Zkusit znovu
        </button>
      ) : view === 'pending' ? (
        <p>Načítám…</p>
      ) : (
        <p>Data</p>
      )}
    </main>
  );
}

const pressRetry = async () => {
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'Zkusit znovu' }).focus();
  await user.keyboard('{Enter}');
};

describe('usePageRetryFocus (#443)', () => {
  it('a successful retry puts the keyboard on the h1 of the loaded page, not before it is shown', async () => {
    render(<Remote />);
    await pressRetry();
    expect(screen.getByText('Načítám…')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
    await act(() => answer({ isError: false }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Mozek' }));
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    render(<Remote />);
    await pressRetry();
    await act(() => answer({ isError: true }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zkusit znovu' }));
  });

  it("a retry that fails into a page without a retry (gone) puts the keyboard on that page's h1, not on <body>", async () => {
    render(<Remote />);
    await pressRetry();
    expect(document.activeElement).toBe(document.body);
    await act(() => answerGone());
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Kurz nenalezen' }));
  });

  it('a recovery nobody pressed for leaves the focus where it is', () => {
    render(<Remote />);
    const elsewhere = screen.getByRole('button', { name: 'Jinde' });
    elsewhere.focus();
    act(() => recover());
    expect(document.activeElement).toBe(elsewhere);
  });
});
