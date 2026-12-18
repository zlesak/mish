import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useRetryFocus } from './useRetryFocus';

type View = 'error' | 'pending' | 'shown';

/**
 * A block that has no data yet and whose read failed, as React Query has it: a retry's `refetch()` puts the query back
 * to `pending` (the notice and its button give way to a skeleton) and resolves with the outcome; the block then shows
 * the data or the error again (a new notice, a new button). `answer` ends the press's refetch the way React Query does:
 * the promise first, the render after. `recover` and `fail` stand for a change nobody pressed for (a refetch on window
 * focus, an invalidation).
 */
let recover: () => void = () => undefined;
let fail: () => void = () => undefined;
let answer: (result: { isError: boolean }) => Promise<void> = async () => undefined;
/** Only the press's refetch resolves; the block still shows its skeleton (React Query renders a moment later). */
let answerOnly: (result: { isError: boolean }) => void = () => undefined;
function Block() {
  const [view, setView] = useState<View>('error');
  useEffect(() => {
    recover = () => setView('shown');
    fail = () => setView('error');
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(view === 'shown', view === 'error', headingRef);
  return (
    <section>
      <h2 ref={headingRef} tabIndex={-1}>
        Výsledky
      </h2>
      <button type="button">Jinde</button>
      {view === 'error' ? (
        <button
          type="button"
          id={retryFocus.retryId}
          onClick={(event) => {
            const pressed = event.currentTarget;
            const refetch = new Promise<{ isError: boolean }>((resolve) => {
              answerOnly = resolve;
              answer = async (result) => {
                resolve(result);
                await Promise.resolve();
                setView(result.isError ? 'error' : 'shown');
              };
            });
            retryFocus.arm(pressed, refetch);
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
    </section>
  );
}

const heading = () => screen.getByRole('heading', { name: 'Výsledky' });
const retryButton = () => screen.getByRole('button', { name: 'Zkusit znovu' });
const pressRetry = async () => {
  const user = userEvent.setup();
  retryButton().focus();
  await user.keyboard('{Enter}');
};
const blurToBody = () => (document.activeElement as HTMLElement).blur();

describe('useRetryFocus (#441)', () => {
  it('no focus while the retry is pending; once the data are shown, the focus goes to the target', async () => {
    render(<Block />);
    await pressRetry();
    expect(screen.getByText('Načítám…')).toBeTruthy();
    expect(document.activeElement).not.toBe(heading());
    await act(() => answer({ isError: false }));
    expect(screen.getByText('Data')).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(heading());
  });

  it('the refetch resolved but the data not yet shown: no focus until the render that shows them', async () => {
    render(<Block />);
    await pressRetry();
    await act(async () => answerOnly({ isError: false }));
    expect(screen.getByText('Načítám…')).toBeTruthy();
    expect(document.activeElement).not.toBe(heading());
    act(() => recover());
    expect(document.activeElement).toBe(heading());
  });

  it('a retry that fails again does not focus the target; the keyboard goes to the new "Zkusit znovu"', async () => {
    render(<Block />);
    await pressRetry();
    await act(() => answer({ isError: true }));
    expect(document.activeElement).not.toBe(heading());
    expect(document.activeElement).toBe(retryButton());
  });

  it('a retry that failed again does not take the focus when the block recovers later by itself', async () => {
    render(<Block />);
    await pressRetry();
    await act(() => answer({ isError: true }));
    // The user clicks a blank spot of the page: the focus is on <body>.
    blurToBody();
    act(() => recover());
    expect(document.activeElement).toBe(document.body);
  });

  it('after a successful retry, a later failure and a recovery by itself do not take the focus again', async () => {
    render(<Block />);
    await pressRetry();
    await act(() => answer({ isError: false }));
    expect(document.activeElement).toBe(heading());
    blurToBody();
    act(() => fail());
    act(() => recover());
    expect(document.activeElement).toBe(document.body);
  });

  it('the outcome of an earlier press is not taken for a later one still pending', async () => {
    render(<Block />);
    await pressRetry();
    await act(() => answer({ isError: false }));
    expect(document.activeElement).toBe(heading());
    act(() => fail());
    await pressRetry();
    // Shown by something else before the new press's refetch has answered.
    act(() => recover());
    expect(document.activeElement).toBe(document.body);
  });

  it('a recovery in the background does not move the focus', () => {
    render(<Block />);
    const elsewhere = screen.getByRole('button', { name: 'Jinde' });
    elsewhere.focus();
    act(() => recover());
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a retry not pressed with the focus on it (a programmatic click) does not move the focus', async () => {
    render(<Block />);
    act(() => retryButton().click());
    await act(() => answer({ isError: false }));
    expect(document.activeElement).toBe(document.body);
  });

  it('a user who moved on while the retry was pending keeps the focus where they are', async () => {
    render(<Block />);
    await pressRetry();
    const elsewhere = screen.getByRole('button', { name: 'Jinde' });
    elsewhere.focus();
    await act(() => answer({ isError: false }));
    expect(document.activeElement).toBe(elsewhere);
  });
});

/** A block that has data from before: its notice (and button) stay while a retry runs; presses can overlap. */
const presses: { resolve: (result: { isError: boolean }) => void; reject: (error: unknown) => void }[] = [];
function BlockOfPresses() {
  const [failed, setFailed] = useState(true);
  useEffect(() => {
    recover = () => setFailed(false);
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(!failed, failed, headingRef);
  return (
    <section>
      <h2 ref={headingRef} tabIndex={-1}>
        Výsledky
      </h2>
      {failed ? (
        <button
          type="button"
          id={retryFocus.retryId}
          onClick={(event) =>
            retryFocus.arm(
              event.currentTarget,
              new Promise((resolve, reject) => {
                presses.push({ resolve, reject });
              }),
            )
          }
        >
          Zkusit znovu
        </button>
      ) : null}
    </section>
  );
}
const pressOnce = () => {
  const retry = retryButton();
  retry.focus();
  act(() => retry.click());
};

describe('useRetryFocus (#441): retries answered out of order or rejected', () => {
  it('a late failed answer of an older press does not drop the arm of a newer press', async () => {
    presses.length = 0;
    render(<BlockOfPresses />);
    pressOnce();
    pressOnce();
    await act(async () => presses[0]!.resolve({ isError: true }));
    await act(async () => presses[1]!.resolve({ isError: false }));
    act(() => recover());
    expect(document.activeElement).toBe(heading());
  });

  it('a late failed answer of an older press, after the newer one succeeded, does not cancel its focus', async () => {
    presses.length = 0;
    render(<BlockOfPresses />);
    pressOnce();
    pressOnce();
    await act(async () => presses[1]!.resolve({ isError: false }));
    await act(async () => presses[0]!.resolve({ isError: true }));
    act(() => recover());
    expect(document.activeElement).toBe(heading());
  });

  it('a rejected retry counts as failed: the keyboard goes back to "Zkusit znovu", and a later recovery does not take it', async () => {
    presses.length = 0;
    render(<BlockOfPresses />);
    pressOnce();
    blurToBody();
    await act(async () => presses[0]!.reject(new Error('down')));
    expect(document.activeElement).toBe(retryButton());
    blurToBody();
    act(() => recover());
    expect(document.activeElement).toBe(document.body);
  });
});
