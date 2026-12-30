import { flushSync } from 'react-dom';
import { PRERENDERED_ATTRIBUTE } from './inject';

/** The parts of the page that both renderings of it have, in the same order. */
const PARTS = 'header, main, footer, section, #intro';

interface Place {
  element: Element;
  /** Whether the focus ring showed: not after a press of the mouse. */
  visible: boolean;
}

/**
 * The application renders its page over the pre-rendered one, and what had the keyboard leaves the document with it: the
 * next Tab would start at the top. `render` (the first render) is run at once, and the keyboard goes back to the same
 * control or text, else to its section, and the page to where it was scrolled. The focus is on nothing, nothing was
 * clicked and the page is at its top: nothing is touched.
 */
export function renderKeepingPlace(root: HTMLElement, render: () => void): void {
  const shown = root.querySelector(`:scope > [${PRERENDERED_ATTRIBUTE}]`);
  if (!shown) return render();
  const place = placeIn(shown);
  // To a step the address names the application goes itself (useStory.ts).
  const step = [...shown.querySelectorAll('[data-scene]')].some(({ id }) => `#${id}` === window.location.hash);
  const top = step ? 0 : window.scrollY;
  if (!place && !top) return render();
  // One render for the whole visit, so that the old page and the new one are both at hand.
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync
  flushSync(render);
  // WebKit goes to the top while the page is emptied.
  if (top && window.scrollY !== top) window.scrollTo({ top, behavior: 'instant' });
  // Something on the new page has asked for the focus itself.
  if (!place || document.activeElement !== document.body) return;
  const target = counterpart(root, shown, place.element);
  if (!target) return;
  if (!target.matches('a[href], button, input, [tabindex]')) {
    target.tabIndex = -1;
    // Chromium would draw the ring at the next key that scrolls.
    if (!place.visible) target.style.outlineStyle = 'none';
  }
  target.focus({ preventScroll: true, focusVisible: place.visible } as FocusOptions);
}

function placeIn(shown: Element): Place | null {
  const main = shown.querySelector('main');
  const active = document.activeElement;
  if (active && active !== main && shown.contains(active))
    return { element: active, visible: active.matches(':focus-visible') };
  // A click into text leaves the focus on the content, or on nothing: the caret says where it was.
  const anchor = window.getSelection()?.anchorNode;
  const clicked = anchor instanceof Element ? anchor : anchor?.parentElement;
  if (clicked && clicked !== main && clicked !== shown && shown.contains(clicked))
    return { element: clicked, visible: false };
  return main && active === main ? { element: main, visible: main.matches(':focus-visible') } : null;
}

/** A link by where it leads, anything else by what it says. */
const sameAs = (element: Element) => element.getAttribute('href') ?? element.textContent;

/** `element` of the pre-rendered page on the application's: itself, else its part of the page, else the content. */
function counterpart(root: Element, shown: Element, element: Element): HTMLElement | null {
  const content = root.querySelector('main');
  const part = element.closest(PARTS);
  if (!part) return content;
  const now = part.id
    ? root.querySelector<HTMLElement>(`[id="${part.id}"]`)
    : root.querySelectorAll<HTMLElement>(part.tagName)[[...shown.querySelectorAll(part.tagName)].indexOf(part)];
  if (!now) return content;
  if (element === part) return now;
  const alike = (scope: Element) =>
    [...scope.querySelectorAll<HTMLElement>(element.tagName)].filter((other) => sameAs(other) === sameAs(element));
  return alike(now)[alike(part).indexOf(element as HTMLElement)] ?? now;
}
