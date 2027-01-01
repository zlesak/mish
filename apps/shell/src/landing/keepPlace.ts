import { flushSync } from 'react-dom';
import { textInSight } from './holdPlace';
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
 * control or text, else to its section, and the text on the screen stays where it was. The focus is on nothing, nothing
 * was clicked and the page is at its top: nothing is touched.
 */
export function renderKeepingPlace(root: HTMLElement, render: () => void): void {
  const shown = root.querySelector(`:scope > [${PRERENDERED_ATTRIBUTE}]`);
  if (!shown) return render();
  const place = placeIn(shown);
  // To a step or a passage the address names the application goes itself (useStory.ts).
  const step = [...shown.querySelectorAll('[data-scene], [data-anchor]')].some(
    ({ id }) => `#${id}` === window.location.hash,
  );
  const top = step ? 0 : window.scrollY;
  if (!place && !top) return render();
  // What the reader's eye is on. The application's page is not as tall (the cookie bar takes its room from the steps),
  // so the same scroll would be another place.
  const content = shown.querySelector('main');
  const held = top && content ? (onScreen(content, place?.element) ?? textInSight(content)) : undefined;
  const heldAt = held?.getBoundingClientRect().top ?? 0;
  // One render for the whole visit, so that the old page and the new one are both at hand.
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync
  flushSync(render);
  if (top) {
    const now = held && counterpart(root, shown, held);
    // Without that text, the same scroll (WebKit goes to the top while the page is emptied).
    const moved = now && sameAs(now) === sameAs(held) ? now.getBoundingClientRect().top - heldAt : top - window.scrollY;
    if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
  }
  // Something on the new page has asked for the focus itself.
  if (!place || document.activeElement !== document.body) return;
  let target = counterpart(root, shown, place.element);
  if (!target) return;
  // A disabled control takes no focus: its part of the page does.
  if (place.element.matches(':disabled')) target = target.closest<HTMLElement>(PARTS) ?? target;
  if (!target.matches('a[href], button, input, [tabindex]')) focusableUntilLeft(target, place.visible);
  target.focus({ preventScroll: true, focusVisible: place.visible } as FocusOptions);
}

/** Text takes the focus only until it loses it: by then the application may have made a control of it. */
function focusableUntilLeft(target: HTMLElement, visible: boolean): void {
  target.tabIndex = -1;
  // Chromium would draw the ring at the next key that scrolls.
  if (!visible) target.style.outlineStyle = 'none';
  const left = () => {
    // The window lost the focus, not the element.
    if (document.activeElement === target) return;
    target.removeEventListener('blur', left);
    target.style.outlineStyle = '';
    if (target.getAttribute('tabindex') === '-1') target.removeAttribute('tabindex');
  };
  target.addEventListener('blur', left);
}

/** `element`, if it is a text or a control of the content that the reader sees. */
function onScreen(content: Element, element: Element | undefined): Element | undefined {
  if (!element || element === content || !content.contains(element) || element.closest('[data-stage]')) return;
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight ? element : undefined;
}

const elementOf = (node: Node | null | undefined) => (node instanceof Element ? node : node?.parentElement);

function placeIn(shown: Element): Place | null {
  const main = shown.querySelector('main');
  const active = document.activeElement;
  if (active && active !== main && shown.contains(active))
    return { element: active, visible: active.matches(':focus-visible') };
  // A press on a disabled control, as page-init.js has noted it.
  const { pressedOn } = document.documentElement as { pressedOn?: EventTarget };
  const disabled = pressedOn instanceof Element && pressedOn.closest(':disabled');
  if (disabled && shown.contains(disabled)) return { element: disabled, visible: false };
  // A click into text leaves the focus on the content, or on nothing: the caret says where it was. A selection over
  // several parts of the page (all of it) is no place.
  const selection = window.getSelection();
  const clicked = elementOf(selection?.anchorNode);
  if (
    clicked &&
    clicked !== main &&
    clicked !== shown &&
    shown.contains(clicked) &&
    elementOf(selection?.focusNode)?.closest(PARTS) === clicked.closest(PARTS)
  )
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
