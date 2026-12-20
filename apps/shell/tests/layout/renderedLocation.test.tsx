// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { lazy, startTransition, Suspense } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { RENDERED_LOCATION_ATTRIBUTE, useRenderedLocation } from '../../src/layout/renderedLocation';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(RENDERED_LOCATION_ATTRIBUTE);
});

const rendered = () => document.documentElement.getAttribute(RENDERED_LOCATION_ATTRIBUTE);

let release: () => void = () => undefined;
const gate = new Promise<void>((resolve) => (release = resolve));
/** A page whose chunk loads until the test releases it. */
const Slow = lazy(async () => {
  await gate;
  return { default: () => <h1>Detail</h1> };
});

function Go({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => startTransition(() => void navigate(to))}>
      go
    </button>
  );
}

function App() {
  useRenderedLocation();
  return (
    <Suspense fallback={<p>loading</p>}>
      <Routes>
        <Route
          path="/list"
          element={
            <>
              <h1>List</h1>
              <Go to="/detail?tab=2" />
            </>
          }
        />
        <Route path="/detail" element={<Slow />} />
      </Routes>
    </Suspense>
  );
}

describe('useRenderedLocation (#483)', () => {
  it('writes the committed location on <html>, and keeps the old one while a transition still shows the old page', async () => {
    render(
      <MemoryRouter initialEntries={['/list?q=a%20b']}>
        <App />
      </MemoryRouter>,
    );
    expect(rendered()).toBe('/list?q=a%20b');
    // No element of its own: nothing for assistive technology, nothing in the layout.
    expect(document.querySelector(`[${RENDERED_LOCATION_ATTRIBUTE}]`)).toBe(document.documentElement);

    await act(async () => screen.getByRole('button', { name: 'go' }).click());
    // The navigation waits for the lazy page: the old page is on screen, and so is its location.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('List');
    expect(rendered()).toBe('/list?q=a%20b');

    await act(async () => {
      release();
      await gate;
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Detail' })).toBeTruthy();
    expect(rendered()).toBe('/detail?tab=2');
  });
});
