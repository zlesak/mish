import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LeaveGuardDialog } from '../../src/leave-guard/LeaveGuardDialog';
import { Dialog } from '../../src/primitives/Dialog/Dialog';
import { MenuButton } from '../../src/primitives/Menu/Menu';
import { LEAVE_GUARD_CHECK_EVENT, useLeaveGuard } from '../../src/leave-guard/useLeaveGuard';

const navigate = vi.fn();
let guard: ReturnType<typeof useLeaveGuard>;
function Page({ dirty }: { dirty: boolean }) {
  const own = useLeaveGuard(dirty, navigate);
  useEffect(() => {
    guard = own;
  });
  const guardNow = own;
  return (
    <>
      <a href="/chapters">Kapitoly</a>
      <a href="https://example.org/x">Ven</a>
      <div contentEditable suppressContentEditableWarning>
        Text s <a href="/chapters/c9">odkazem v editoru</a>.
      </div>
      <LeaveGuardDialog
        isOpen={guardNow.pending !== null}
        title="Odejít bez uložení?"
        text="Neuloženo."
        closeLabel="Zavřít"
        stayLabel="Zůstat"
        leaveLabel="Odejít bez uložení"
        saveLabel="Uložit jako koncept"
        onStay={guardNow.stay}
        onLeave={guardNow.leave}
        onSave={() => void guardNow.saveThenLeave(async () => guardNow.release('/chapters/c1'))}
      />
    </>
  );
}

// The account menu: React Aria keeps a press on an item to itself and closes on it, which a held link never gets to.
describe('#762: a held link in an open menu', () => {
  function Editor() {
    const own = useLeaveGuard(true, navigate);
    useEffect(() => {
      guard = own;
    });
    return (
      <MenuButton aria-label="Účet" items={[{ id: 'profile', label: 'Můj profil', href: '/profile' }]}>
        Účet
      </MenuButton>
    );
  }

  it.each(['the pointer', 'the keyboard'])('closes the menu and gives its button the focus (%s)', async (by) => {
    const user = userEvent.setup();
    render(<Editor />);
    const button = screen.getByRole('button', { name: 'Účet' });
    if (by === 'the pointer') {
      await user.click(button);
      await user.click(screen.getByRole('menuitem', { name: 'Můj profil' }));
    } else {
      button.focus();
      await user.keyboard('{Enter}');
      await user.keyboard('{Enter}');
    }
    expect(guard.pending).toBe('/profile');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  // Only a menu: Escape would close a dialog with what is in it.
  it('sends no Escape to a held link in something else, so a dialog with it stays open', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onKeyDown = vi.fn();
    function InDialog() {
      const own = useLeaveGuard(true, navigate);
      useEffect(() => {
        guard = own;
      });
      return (
        <Dialog isOpen onOpenChange={onOpenChange} title="Nápověda" closeLabel="Zavřít">
          <a href="/profile" onKeyDown={onKeyDown}>
            Můj profil
          </a>
        </Dialog>
      );
    }
    render(<InDialog />);
    await user.click(screen.getByRole('link', { name: 'Můj profil' }));
    expect(guard.pending).toBe('/profile');
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

const somethingUnsaved = () => !window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, { cancelable: true }));

describe('useLeaveGuard: a save on its way (#715)', () => {
  let own: ReturnType<typeof useLeaveGuard>;
  function Saving({ dirty = false, sending = false, covered = false }) {
    const g = useLeaveGuard(dirty, navigate, sending, covered);
    useEffect(() => {
      own = g;
    });
    return (
      <>
        <a href="/chapters">Kapitoly</a>
        <a href="/models">Modely</a>
        <span data-testid="pending">{String(g.pending)}</span>
      </>
    );
  }
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const pending = () => screen.getByTestId('pending').textContent;
  const ask = () => fireEvent.click(screen.getByText('Kapitoly'));

  it('a reload and a link ask, not once it is stored', () => {
    navigate.mockReset();
    const { rerender } = render(<Saving sending />);
    expect(reloadAsks()).toBe(true);
    expect(somethingUnsaved()).toBe(true);
    ask();
    expect(pending()).toBe('/chapters');
    act(() => own.stay());
    rerender(<Saving />);
    expect(reloadAsks()).toBe(false);
  });

  it('tells who asks before leaving that a save is running', () => {
    const asked = () => {
      const event = new CustomEvent(LEAVE_GUARD_CHECK_EVENT, { cancelable: true, detail: {} });
      window.dispatchEvent(event);
      return event.detail as { saving?: boolean };
    };
    const { rerender } = render(<Saving dirty />);
    expect(asked().saving).toBeUndefined();
    rerender(<Saving dirty sending />);
    expect(asked().saving).toBe(true);
  });

  it('the save ends well while the question is open: the question goes and the author gets there', () => {
    navigate.mockReset();
    const { rerender } = render(<Saving sending />);
    ask();
    act(() => own.saved());
    expect(navigate).not.toHaveBeenCalled();
    rerender(<Saving />);
    expect(pending()).toBe('null');
    expect(navigate).toHaveBeenCalledWith('/chapters');
  });

  it('gives way to a dialog the form opens', () => {
    const { rerender } = render(<Saving dirty sending />);
    ask();
    rerender(<Saving dirty covered />);
    expect(pending()).toBe('null');
  });

  it('a later question wins over the one "save and leave" was pressed for', async () => {
    navigate.mockReset();
    const { rerender } = render(<Saving dirty />);
    ask();
    let finish!: () => void;
    void act(() => void own.saveThenLeave(() => new Promise<void>((resolve) => (finish = resolve))));
    rerender(<Saving dirty sending />);
    fireEvent.click(screen.getByText('Modely'));
    act(() => own.release('/done'));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/models', { state: { savedAt: expect.any(Number) } });
    await act(async () => finish());
  });

  it('#881: a second "save and leave" keeps its destination when the first one gives up', async () => {
    navigate.mockReset();
    render(<Saving dirty />);
    let drop!: () => void;
    let finish!: () => void;
    ask();
    void act(() => void own.saveThenLeave(() => new Promise<void>((resolve) => (drop = resolve))));
    ask();
    void act(() => void own.saveThenLeave(() => new Promise<void>((resolve) => (finish = resolve))));
    await act(async () => drop());
    act(() => own.release('/done'));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/chapters', { state: { savedAt: expect.any(Number) } });
    await act(async () => finish());
  });

  it('release() takes the author where the open question was about', () => {
    navigate.mockReset();
    render(<Saving dirty sending />);
    ask();
    act(() => own.release('/chapters/c1'));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/chapters', { state: { savedAt: expect.any(Number) } });
    expect(pending()).toBe('null');
  });

  it('a failed save leaves the question open while something is unsaved, and closes it when nothing is', () => {
    navigate.mockReset();
    const { rerender } = render(<Saving dirty sending />);
    ask();
    rerender(<Saving dirty />);
    expect(pending()).toBe('/chapters');
    rerender(<Saving />);
    expect(pending()).toBe('null');
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('useLeaveGuard', () => {
  it('#456: answers the check of a navigation without a link (the guided tour): only while it has unsaved changes', () => {
    navigate.mockReset();
    const { rerender, unmount } = render(<Page dirty={false} />);
    expect(somethingUnsaved()).toBe(false);
    rerender(<Page dirty />);
    expect(somethingUnsaved()).toBe(true);
    // Left on purpose (Odejít bez uložení, or a save): nothing to protect any more.
    fireEvent.click(screen.getByText('Kapitoly'));
    act(() => guard.leave());
    expect(somethingUnsaved()).toBe(false);
    unmount();
    expect(somethingUnsaved()).toBe(false);
  });

  it('#456: a guard unmounted while still dirty (left by Back, which it does not catch) no longer answers the check', () => {
    navigate.mockReset();
    const { unmount } = render(<Page dirty />);
    expect(somethingUnsaved()).toBe(true);
    unmount();
    expect(somethingUnsaved()).toBe(false);
  });

  it('NAV-006: a clean form lets a link through', () => {
    navigate.mockReset();
    render(<Page dirty={false} />);
    expect(fireEvent.click(screen.getByText('Kapitoly'))).toBe(true);
    expect(guard.pending).toBeNull();
  });

  it('NAV-006: a dirty form asks with three choices; Zůstat keeps the user', async () => {
    navigate.mockReset();
    render(<Page dirty />);
    expect(fireEvent.click(screen.getByText('Kapitoly'))).toBe(false);
    expect(await screen.findByRole('button', { name: 'Zůstat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Odejít bez uložení' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Uložit jako koncept' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zůstat' }));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('NAV-006: Odejít bez uložení navigates to where the user was heading', async () => {
    navigate.mockReset();
    render(<Page dirty />);
    fireEvent.click(screen.getByText('Kapitoly'));
    fireEvent.click(await screen.findByRole('button', { name: 'Odejít bez uložení' }));
    expect(navigate).toHaveBeenCalledWith('/chapters', undefined);
  });

  it('NAV-006: Uložit jako koncept saves, then goes where the user was heading, not to the entity', async () => {
    navigate.mockReset();
    render(<Page dirty />);
    fireEvent.click(screen.getByText('Kapitoly'));
    fireEvent.click(await screen.findByRole('button', { name: 'Uložit jako koncept' }));
    await act(async () => {});
    expect(navigate).toHaveBeenCalledWith('/chapters', { state: { savedAt: expect.any(Number) } });
  });

  it('release after a save with something left to do goes to its own page, with state', () => {
    navigate.mockReset();
    render(<Page dirty />);
    act(() => guard.release('/e', { publishFailed: true }, true));
    expect(navigate).toHaveBeenCalledWith('/e', {
      state: { publishFailed: true, savedAt: expect.any(Number) },
      replace: true,
    });
  });

  it('#574: a save that ends after the editor was left does not navigate', () => {
    navigate.mockReset();
    const { unmount } = render(<Page dirty />);
    expect(guard.isOpen()).toBe(true);
    unmount();
    expect(guard.isOpen()).toBe(false);
    guard.release('/e', { publishFailed: true }, true);
    guard.release('/d');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('#574: an editor mounted twice by StrictMode is open and navigates', () => {
    navigate.mockReset();
    render(
      <StrictMode>
        <Page dirty />
      </StrictMode>,
    );
    act(() => guard.release('/d'));
    // #716: the state says the page is reached by a save, also for the one who has to say the page did not load.
    expect(navigate).toHaveBeenCalledWith('/d', { state: { savedAt: expect.any(Number) } });
  });

  it('go asks when dirty and navigates when clean', () => {
    navigate.mockReset();
    const { rerender } = render(<Page dirty={false} />);
    act(() => guard.go('/x'));
    expect(navigate).toHaveBeenCalledWith('/x', undefined);
    rerender(<Page dirty />);
    act(() => guard.go('/y'));
    expect(guard.pending).toBe('/y');
  });

  it('a click on a link inside an editable area (the chapter editor) only places the caret: no dialog (CH-035 e2e)', () => {
    navigate.mockReset();
    render(<Page dirty />);
    fireEvent.click(screen.getByText('odkazem v editoru'));
    expect(guard.pending).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('a link to another origin is left alone', () => {
    render(<Page dirty />);
    expect(fireEvent.click(screen.getByText('Ven'))).toBe(true);
  });
});

describe('#763: a saved form takes nothing more while the next page is on its way', () => {
  let own: ReturnType<typeof useLeaveGuard>;
  function Form() {
    const g = useLeaveGuard(false, navigate);
    useEffect(() => {
      own = g;
    });
    return null;
  }
  const form = () => {
    const main = document.body.appendChild(document.createElement('main'));
    main.id = 'main-content';
    return { main, view: render(<Form />) };
  };

  it('from the release until the form is gone', () => {
    const { main, view } = form();
    act(() => own.release('/chapters/c1'));
    expect(main.hasAttribute('inert')).toBe(true);
    view.unmount();
    expect(main.hasAttribute('inert')).toBe(false);
    main.remove();
  });

  it('at Back, leaves a focus that is somewhere else than <body> where it is', async () => {
    const { main, view } = form();
    main.tabIndex = -1;
    const elsewhere = document.body.appendChild(document.createElement('button'));
    act(() => own.release('/chapters/c1'));
    elsewhere.focus();
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(document.activeElement).toBe(elsewhere);
    view.unmount();
    main.remove();
    elsewhere.remove();
  });

  it('or until Back returns to it, with the keyboard on it', async () => {
    const { main, view } = form();
    main.tabIndex = -1;
    act(() => own.release('/chapters/c1'));
    // WebKit still takes the content for inert while the step is being dispatched, and ignores focus() then.
    const focus = main.focus.bind(main);
    vi.spyOn(main, 'focus').mockImplementation((options) => {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- only it tells that the step is being dispatched
      if (window.event?.type !== 'popstate') focus(options);
    });
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(main.hasAttribute('inert')).toBe(false);
    // What had the focus lost it when the content was taken out of reach.
    expect(document.activeElement).toBe(main);
    view.unmount();
    main.remove();
  });

  it('not when it goes on under the address it has', () => {
    const { main, view } = form();
    act(() => own.release(window.location.pathname, undefined, true));
    expect(main.hasAttribute('inert')).toBe(false);
    view.unmount();
    main.remove();
  });
});

describe('useLeaveGuard: a browser that does not focus what is pressed (Safari, #874)', () => {
  it('"Zůstat" returns the keyboard to the pressed link, not to the page', async () => {
    const user = userEvent.setup();
    render(<Page dirty />);
    const link = screen.getByRole('link', { name: 'Kapitoly' });
    // A click without the focus, as there.
    fireEvent.click(link);
    await user.click(screen.getByRole('button', { name: 'Zůstat' }));
    await waitFor(() => expect(document.activeElement).toBe(link));
  });
});
