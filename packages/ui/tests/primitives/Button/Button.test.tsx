// #386: React Aria's Button announces its pending state through the shared live announcer: a `role="img"` node in a
// `role="log"` region whose `aria-labelledby` names the button, left there for 7 s. A form that is replaced after the
// save (the course editor remounts per version, a dialog closes, a page navigates) removed the button and left a
// nameless `img` in the page (axe `role-img-alt`, serious) – while the save's toast was on screen.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropDanglingAnnouncements } from '../../../src/internal/announcer';
import { axeViolations, danglingReferences } from '../../a11y';
import { Button } from '../../../src/primitives/Button/Button';

const announcements = () => [...document.querySelectorAll('[data-live-announcer] [aria-labelledby]')];

afterEach(() => {
  for (const node of announcements()) node.remove();
});

/** A form whose save makes the button pending and then replaces the form (a new key), as the course editor does. */
function ReplacedForm({ label }: { label?: string }) {
  const [state, setState] = useState({ version: 1, pending: false });
  return (
    <div key={state.version}>
      <Button
        aria-label={label}
        isPending={state.pending}
        pendingLabel="Ukládá se"
        onPress={() => setState((s) => ({ ...s, pending: true }))}
      >
        Uložit kurz
      </Button>
      <button type="button" onClick={() => setState((s) => ({ version: s.version + 1, pending: false }))}>
        hotovo
      </button>
    </div>
  );
}

describe('Button pending announcement (#386)', () => {
  it('a pending button that is replaced leaves no announcement naming it', async () => {
    const user = userEvent.setup();
    render(<ReplacedForm />);
    await user.click(screen.getByRole('button', { name: 'Uložit kurz' }));
    // React Aria did announce the pending state (the screen reader hears it); the node names the button.
    expect(announcements()).toHaveLength(1);
    expect(danglingReferences()).toEqual([]);

    act(() => screen.getByRole('button', { name: 'hotovo' }).click());
    expect(danglingReferences()).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('the same for a button named by aria-label (the announcement names the button and its progress bar)', async () => {
    const user = userEvent.setup();
    render(<ReplacedForm label="Uložit" />);
    await user.click(screen.getByRole('button', { name: 'Uložit' }));
    expect(announcements()).toHaveLength(1);
    act(() => screen.getByRole('button', { name: 'hotovo' }).click());
    expect(danglingReferences()).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('a button that stays keeps its announcement, and so does another pending button', async () => {
    const user = userEvent.setup();
    function Two() {
      const [shown, setShown] = useState(true);
      const [pending, setPending] = useState({ a: false, b: false });
      return (
        <>
          <Button isPending={pending.a} pendingLabel="Ukládá se" onPress={() => setPending((p) => ({ ...p, a: true }))}>
            Zůstává
          </Button>
          {shown ? (
            <Button
              isPending={pending.b}
              pendingLabel="Ukládá se"
              onPress={() => setPending((p) => ({ ...p, b: true }))}
            >
              Zmizí
            </Button>
          ) : null}
          <button type="button" onClick={() => setShown(false)}>
            skrýt
          </button>
        </>
      );
    }
    render(<Two />);
    await user.click(screen.getByRole('button', { name: 'Zůstává' }));
    await user.click(screen.getByRole('button', { name: /Zmizí/ }));
    expect(announcements()).toHaveLength(2);
    act(() => screen.getByRole('button', { name: 'skrýt' }).click());
    expect(announcements()).toHaveLength(1);
    expect(danglingReferences()).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('a button named by aria-label that stays: the start announcement naming the gone progress bar is dropped', async () => {
    const user = userEvent.setup();
    function Stays() {
      const [pending, setPending] = useState(false);
      return (
        <>
          <Button aria-label="Uložit" isPending={pending} pendingLabel="Ukládá se" onPress={() => setPending(true)}>
            Uložit
          </Button>
          <button type="button" onClick={() => setPending(false)}>
            hotovo
          </button>
        </>
      );
    }
    render(<Stays />);
    const button = screen.getByRole('button', { name: 'Uložit' });
    await user.click(button);
    act(() => screen.getByRole('button', { name: 'hotovo' }).click());
    expect(danglingReferences()).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('dropDanglingAnnouncements (#386)', () => {
  it('also drops an announcement React Aria adds a moment later (its first one is delayed 100 ms)', () => {
    vi.useFakeTimers();
    try {
      const announcer = document.createElement('div');
      announcer.dataset['liveAnnouncer'] = 'true';
      announcer.innerHTML =
        '<div role="log"><div role="img" aria-labelledby="kept"></div></div><span id="kept">Uložit</span>';
      document.body.prepend(announcer);
      dropDanglingAnnouncements();
      const late = document.createElement('div');
      late.setAttribute('role', 'img');
      late.setAttribute('aria-labelledby', 'gone');
      announcer.firstElementChild?.append(late);
      vi.advanceTimersByTime(150);
      expect([...announcer.querySelectorAll('[role="img"]')].map((n) => n.getAttribute('aria-labelledby'))).toEqual([
        'kept',
      ]);
      announcer.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
