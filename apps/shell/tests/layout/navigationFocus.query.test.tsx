// @vitest-environment jsdom
// #253: focus moves to the new page only on a real navigation (another path, or a fragment). A listing that writes its
// filters to the URL (search, a filter, sorting, paging by query) stays on the same page, so the focus stays where the
// user is: typing a letter into the search box must not throw the focus onto <main>.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useNavigate, useSearchParams } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { NavigationFocusRequest, useFocusAfterNavigation } from '../../src/layout/navigationFocus';

afterEach(() => cleanup());
// jsdom has no layout: scrolling to the fragment is a no-op here.
Element.prototype.scrollIntoView = () => {};

const nav: { current: (to: string | number) => void } = { current: () => {} };
const navigateTo = (to: string | number) => nav.current(to);

function Listing() {
  useFocusAfterNavigation(true);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  useEffect(() => {
    nav.current = (to) => void navigate(to as string);
  });
  return (
    <main id={MAIN_CONTENT_ID} tabIndex={-1}>
      <label>
        Hledat
        <input
          value={params.get('q') ?? ''}
          onChange={(e) => setParams({ q: e.currentTarget.value }, { replace: params.has('q') })}
        />
      </label>
      <section id="contact">Kontakt</section>
    </main>
  );
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <NavigationFocusRequest />
      <Routes>
        <Route path="/chapters" element={<Listing />} />
        <Route path="/models" element={<Listing />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('focus after navigation (#253)', () => {
  it('typing several characters into a search that writes the URL keeps the focus in the input', () => {
    renderAt('/chapters');
    const input = screen.getByRole('textbox', { name: 'Hledat' });
    input.focus();
    for (const text of ['f', 'fe', 'fem', 'femu', 'femur']) {
      fireEvent.change(input, { target: { value: text } });
      expect(document.activeElement).toBe(input);
    }
    expect((input as HTMLInputElement).value).toBe('femur');
    expect(document.activeElement).toBe(input);
  });

  it('a change of the query alone (filter, sort, Back to another filter) does not move the focus', () => {
    renderAt('/chapters?q=a');
    const input = screen.getByRole('textbox', { name: 'Hledat' });
    input.focus();
    act(() => navigateTo('/chapters?q=a&sort=updated'));
    act(() => navigateTo(-1));
    expect(document.activeElement).toBe(input);
  });

  it('reader steps (DEVCR round 2): same path and fragment, new query → the fragment target takes the focus each time', () => {
    renderAt('/chapters?subchapter=s1#contact');
    const input = screen.getByRole('textbox', { name: 'Hledat' });
    input.focus();
    act(() => navigateTo('/chapters?subchapter=s2#contact'));
    expect(document.activeElement?.id).toBe('contact');
    input.focus();
    act(() => navigateTo('/chapters?subchapter=s3#contact'));
    expect(document.activeElement?.id).toBe('contact');
  });

  it('another path moves the focus to the main content; a fragment to its element', () => {
    renderAt('/chapters');
    screen.getByRole('textbox', { name: 'Hledat' }).focus();
    act(() => navigateTo('/models?q=x'));
    expect(document.activeElement?.id).toBe(MAIN_CONTENT_ID);
    act(() => navigateTo('/models?q=x#contact'));
    expect(document.activeElement?.id).toBe('contact');
  });
});
