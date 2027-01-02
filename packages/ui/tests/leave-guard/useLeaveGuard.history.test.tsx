import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_STEP_EVENT, watchHistorySteps } from '../../src/leave-guard/historySteps';
import { LeaveGuardDialog } from '../../src/leave-guard/LeaveGuardDialog';
import { useLeaveGuard } from '../../src/leave-guard/useLeaveGuard';

let nav: ReturnType<typeof useNavigate>;
let save: () => Promise<unknown> = async () => undefined;
let guard: ReturnType<typeof useLeaveGuard>;

function Form() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState('');
  // `/form/:id/sub` is a page of the form's own: the form stays mounted there.
  const own = useLeaveGuard(text !== '', navigate, false, false, (path) =>
    [`/form/${id}`, `/form/${id}/sub`].includes(path),
  );
  useEffect(() => {
    nav = navigate;
    guard = own;
  });
  return (
    <>
      <h1>
        form {id} {params.get('tab')}
      </h1>
      <button onClick={() => setParams({ tab: 'x' })}>tab</button>
      <input aria-label="text" value={text} onChange={(e) => setText(e.target.value)} />
      <LeaveGuardDialog
        isOpen={own.pending !== null}
        title="Odejít bez uložení?"
        text="Neuloženo."
        closeLabel="Zavřít"
        stayLabel="Zůstat"
        leaveLabel="Odejít bez uložení"
        saveLabel="Uložit koncept"
        onStay={own.stay}
        onLeave={own.leave}
        onSave={() =>
          void own.saveThenLeave(async () => {
            await save();
            own.release('/form/saved');
          })
        }
      />
    </>
  );
}

function Plain() {
  const navigate = useNavigate();
  useEffect(() => {
    nav = navigate;
  });
  return <h1>page {useParams()['*']}</h1>;
}

function app() {
  return render(
    <StrictMode>
      <BrowserRouter>
        <Routes>
          <Route path="/form/:id/sub?" element={<Form />} />
          <Route path="*" element={<Plain />} />
        </Routes>
      </BrowserRouter>
    </StrictMode>,
  );
}

/** Traversals of jsdom are asynchronous; a guard's own step back comes after the one it undoes. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const go = async (...deltas: number[]) => {
  for (const delta of deltas) window.history.go(delta);
  await settle();
};
const visit = async (...paths: string[]) => {
  for (const path of paths) await act(async () => void (await nav(path)));
};
const at = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
const heading = () => screen.getByRole('heading', { hidden: true }).textContent;
const dialog = () => screen.queryByRole('alertdialog');
const press = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name }));
  await settle();
};
const type = (value: string) => fireEvent.change(screen.getByLabelText('text'), { target: { value } });
const typed = () => (screen.getByLabelText('text') as HTMLInputElement).value;

/** /a → /b → /form/1 → /c, standing on the form with `text` typed. */
async function onTheForm(text = 'rozepsáno') {
  app();
  await visit('/b', '/form/1', '/c');
  await go(-1);
  expect(at()).toBe('/form/1');
  if (text) type(text);
}

describe('useLeaveGuard: Back and Forward', () => {
  beforeAll(watchHistorySteps);
  beforeEach(() => {
    save = async () => undefined;
    window.history.pushState(null, '', '/a');
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ['Back', -1, '/b', 'page b'],
    ['Forward', 1, '/c', 'page c'],
    ['Back two entries at once', -2, '/a', 'page a'],
  ])('%s asks; staying keeps the form, leaving goes there by one press', async (_name, delta, path, title) => {
    await onTheForm();
    const length = window.history.length;
    await go(delta);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(at()).toBe('/form/1');
    await press('Zůstat');
    expect(dialog()).toBeNull();
    expect(typed()).toBe('rozepsáno');
    expect(window.history.length).toBe(length);
    await go(delta);
    await press('Odejít bez uložení');
    expect(at()).toBe(path);
    expect(heading()).toBe(title);
  });

  it('a step between the form and a page of its own asks nothing, and the form keeps what was typed', async () => {
    await onTheForm();
    await visit('/form/1/sub');
    await go(-1);
    expect(at()).toBe('/form/1');
    expect(dialog()).toBeNull();
    await go(1);
    expect(at()).toBe('/form/1/sub');
    expect(dialog()).toBeNull();
    expect(typed()).toBe('rozepsáno');
  });

  it('after staying, Back and Forward lead where they did before', async () => {
    await onTheForm();
    await go(-1);
    await press('Zůstat');
    await go(1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/c');
    await go(-1);
    expect(at()).toBe('/form/1');
    await go(-1);
    expect(at()).toBe('/b');
  });

  it('pressed again while the question is open: the form stays and the last step is the one taken', async () => {
    await onTheForm();
    await go(-1);
    await go(-2);
    expect(at()).toBe('/form/1');
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/a');
  });

  it('pressed several times before the first one is undone', async () => {
    await onTheForm();
    await go(-1, -1, 1, -1, -1);
    expect(at()).toBe('/form/1');
    expect(typed()).toBe('rozepsáno');
    await press('Zůstat');
    await go(-1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('a clean form lets Back through and adds no entry', async () => {
    await onTheForm('');
    const length = window.history.length;
    await go(-1);
    expect(at()).toBe('/b');
    expect(dialog()).toBeNull();
    expect(window.history.length).toBe(length);
  });

  it('steps between entries of the same page do not ask (a query the page writes, a fragment)', async () => {
    app();
    await visit('/b', '/form/1');
    type('x');
    fireEvent.click(screen.getByRole('button', { name: 'tab' }));
    await settle();
    await visit('/form/1?tab=x#part');
    await go(-1);
    await go(-1);
    expect(at()).toBe('/form/1');
    expect(dialog()).toBeNull();
    await go(2);
    expect(at()).toBe('/form/1?tab=x#part');
    expect(dialog()).toBeNull();
    expect(typed()).toBe('x');
    // ...and the page behind them is still the one asked about, from any of them.
    await go(-3);
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('Uložit koncept saves, then takes the step', async () => {
    await onTheForm();
    await go(-1);
    await press('Uložit koncept');
    expect(at()).toBe('/b');
  });

  it('Back during that save asks again; staying lets the save end where the first step led', async () => {
    let end = () => {};
    save = () => new Promise<void>((resolve) => void (end = resolve));
    await onTheForm();
    await go(-1);
    await press('Uložit koncept');
    await go(1);
    expect(dialog()).not.toBeNull();
    await press('Zůstat');
    await act(async () => end());
    await settle();
    expect(at()).toBe('/b');
  });

  it('two guards at once: one question, and leaving takes the step without the other asking', async () => {
    const Second = () => {
      useLeaveGuard(true, useNavigate());
      return null;
    };
    await onTheForm();
    const second = render(
      <BrowserRouter>
        <Second />
      </BrowserRouter>,
    );
    await go(-1);
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
    second.unmount();
  });

  it('a form that has nothing to lose by the time its entry is reached is not asked about', async () => {
    await onTheForm();
    // The guard's own listener of the step is older than this one: it has asked for the way back already.
    window.addEventListener(HISTORY_STEP_EVENT, () => type(''), { once: true });
    await go(-1);
    expect(dialog()).toBeNull();
    expect(at()).toBe('/form/1');
    await go(-1);
    expect(at()).toBe('/b');
  });

  it('after a replaced address (the create of a new entity) Back asks and goes back', async () => {
    app();
    await visit('/b', '/form/new');
    type('x');
    await act(async () => void (await nav('/form/7', { replace: true })));
    const length = window.history.length;
    await go(-1);
    await press('Zůstat');
    expect(at()).toBe('/form/7');
    expect(window.history.length).toBe(length);
    await go(-1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('several entries back after the page wrote its query: the way back is to the last entry', async () => {
    app();
    await visit('/b', '/form/1');
    type('x');
    fireEvent.click(screen.getByRole('button', { name: 'tab' }));
    await settle();
    await go(-2);
    expect(at()).toBe('/form/1?tab=x');
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('a later listener of the history does not hear of a step that is asked about', async () => {
    await onTheForm();
    const heard: string[] = [];
    const listen = () => heard.push(window.location.pathname);
    window.addEventListener('popstate', listen);
    await go(-1);
    window.removeEventListener('popstate', listen);
    expect(heard).toEqual([]);
  });

  /** Back, with `during` run after the guard has seen the step and before it has undone it. */
  async function backWhile(during: () => void) {
    window.addEventListener(HISTORY_STEP_EVENT, () => act(during), { once: true });
    await go(-1);
  }

  it('a create that ends on the way back gives its address to the form’s entry, not to the one stepped to', async () => {
    app();
    await visit('/b', '/form/new');
    type('x');
    await backWhile(() => guard.replace('/form/7'));
    expect(at()).toBe('/form/7');
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
    await go(1);
    expect(at()).toBe('/form/7');
  });

  it('a save that ends on the way back goes to its page from the form’s entry, and nothing is asked', async () => {
    await onTheForm();
    await backWhile(() => guard.release('/form/saved'));
    expect(at()).toBe('/form/saved');
    expect(dialog()).toBeNull();
    await go(-1);
    expect(at()).toBe('/form/1');
  });

  it('Back right after a create, before the page rendered it: the new address is the form’s', async () => {
    app();
    await visit('/b', '/form/new');
    type('x');
    // One `act`: the page renders only at its end, after the step.
    await act(async () => {
      guard.replace('/form/7');
      window.history.go(-1);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    });
    expect(at()).toBe('/form/7');
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
    await go(1);
    expect(at()).toBe('/form/7');
  });

  it('a navigation past the guard on the way back: the next Back of a clean page is the router’s', async () => {
    await onTheForm();
    // As a browser does: a navigation drops the step that is still under way.
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => undefined);
    window.addEventListener(HISTORY_STEP_EVENT, () => act(() => void nav('/elsewhere')), { once: true });
    window.history.back();
    await settle();
    expect(heading()).toBe('page elsewhere');
    window.history.back();
    await settle();
    expect(at()).toBe('/b');
    expect(heading()).toBe('page b');
    expect(dialog()).toBeNull();
  });

  it('a navigation past the guard that keeps the form ends the step: the form’s next navigation is not held', async () => {
    await onTheForm();
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => undefined);
    window.addEventListener(HISTORY_STEP_EVENT, () => act(() => void nav('/form/1?tab=x')), { once: true });
    window.history.back();
    await settle();
    expect(heading()).toBe('form 1 x');
    act(() => guard.replace('/form/7'));
    expect(at()).toBe('/form/7');
    window.history.back();
    await settle();
    expect(at()).toBe('/form/7');
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('a form made clean and dirty again on the way back, with a create waiting: its entry stays the one noted', async () => {
    app();
    await visit('/b', '/form/new');
    type('x');
    window.addEventListener(
      HISTORY_STEP_EVENT,
      () => {
        act(() => {
          guard.replace('/form/7');
          type('');
        });
        act(() => {
          type('y');
        });
      },
      { once: true },
    );
    await go(-1);
    expect(at()).toBe('/form/7');
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('a step back the browser never makes: the form’s address is written again and the question asked', async () => {
    await onTheForm();
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => undefined);
    window.history.back();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1200)));
    expect(at()).toBe('/form/1');
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    await press('Zůstat');
    await go(-1);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('a chosen step the browser never makes does not let the next guard’s step through', async () => {
    await onTheForm();
    await go(-1);
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => undefined);
    await press('Odejít bez uložení');
    const Second = () => {
      useLeaveGuard(true, useNavigate());
      return null;
    };
    render(
      <BrowserRouter>
        <Second />
      </BrowserRouter>,
    );
    window.history.back();
    await settle();
    expect(at()).toBe('/form/1');
  });

  it('two entries with one number: staying ends at the form’s address', async () => {
    app();
    await visit('/b', '/c', '/d');
    // As after a fragment typed by hand: the router numbers its entries from there again.
    window.history.pushState(null, '', '/d#x');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await settle();
    await visit('/form/1');
    type('x');
    await go(-3);
    expect(at()).toBe('/form/1');
    await press('Zůstat');
    expect(at()).toBe('/form/1');
    expect(typed()).toBe('x');
  });

  it('a link asked about, then Back: the step back is what is taken', async () => {
    await onTheForm();
    act(() => guard.go('/elsewhere'));
    await go(-1);
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('an entry a plain fragment link creates gets its number, so the pages behind it are still counted', async () => {
    await onTheForm();
    const link = document.body.appendChild(Object.assign(document.createElement('a'), { href: '#part' }));
    const before = (window.history.state as { idx: number }).idx;
    fireEvent.click(link);
    await settle();
    expect(window.history.state).toEqual({ idx: before + 1 });
    fireEvent.click(link);
    await settle();
    expect(window.history.state).toEqual({ idx: before + 1 });
    link.remove();
    await go(-2);
    expect(at()).toBe('/form/1#part');
    await press('Odejít bez uložení');
    expect(at()).toBe('/b');
  });

  it('an entry without a number (not written by the router) is asked about as well', async () => {
    app();
    window.history.pushState(null, '', '/form/1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await settle();
    type('x');
    await go(-1);
    expect(at()).toBe('/form/1');
    await press('Odejít bez uložení');
    expect(at()).toBe('/a');
  });
});
