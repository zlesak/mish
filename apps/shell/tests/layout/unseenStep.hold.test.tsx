// @vitest-environment jsdom
// #823: which steps of the history are held back, and what becomes of the held one. jsdom traverses on timers of its
// own, so the browser's event comes while the hold's own timer (faked) still waits.
import { act, cleanup, render } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { holdUnseenSteps, SeenPage } from '../../src/layout/unseenStep';

/** `isTrusted` of each `popstate` the listeners after the hold hear: true = the browser's own, false = sent again. */
let heard: boolean[] = [];
const listen = (event: Event) => heard.push(event.isTrusted);
let stop: () => void;

beforeAll(() => {
  stop = holdUnseenSteps();
  window.addEventListener('popstate', listen);
});
afterAll(() => {
  stop();
  window.removeEventListener('popstate', listen);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The entries `paths`, with the last one current. */
function walk(...paths: string[]) {
  window.history.replaceState(null, '', paths[0]);
  for (const path of paths.slice(1)) window.history.pushState(null, '', path);
  heard = [];
}
/** A step of the history, up to its event: that the hold stops, so it is awaited as the address. */
async function go(delta: number) {
  const from = window.location.pathname;
  window.history.go(delta);
  while (window.location.pathname === from) await new Promise((resolve) => setImmediate(resolve));
}

let navigate: NavigateFunction;
function Nav() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return null;
}
/** The pages shown: the first, then each of `more` by a link. */
async function show(first: string, ...more: string[]) {
  render(
    <MemoryRouter initialEntries={[first]}>
      <Nav />
      <SeenPage />
    </MemoryRouter>,
  );
  for (const path of more) await act(async () => void navigate(path));
}

describe('a step of the history', () => {
  it('to a page shown by a link goes at once, and so does one that differs by an id only', async () => {
    await show('/first', '/courses/a1');
    walk('/courses/b2', '/elsewhere');
    await go(-1);
    expect(heard).toEqual([true]);
  });

  it('to a page whose word is not the id’s is held', async () => {
    await show('/courses/a1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    walk('/courses/groups', '/elsewhere');
    await go(-1);
    expect(heard).toEqual([]);
    vi.runAllTimers();
    expect(heard).toEqual([false]);
  });

  it('that follows a held one takes its place: the held one is not sent', async () => {
    await show('/shown');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    walk('/shown', '/never', '/elsewhere');
    await go(-1);
    await go(-1);
    expect(heard).toEqual([true]);
    vi.runAllTimers();
    expect(heard).toEqual([true]);
  });

  it('held leaves the page still shown where it was, though the browser moved it to the place of the entry', async () => {
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('scrollX', 0);
    vi.stubGlobal('scrollY', 500);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    walk('/unknown', '/elsewhere');
    await go(-1);
    // As the browser does after the event.
    vi.stubGlobal('scrollY', 40);
    vi.runAllTimers();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 500);
  });
});
