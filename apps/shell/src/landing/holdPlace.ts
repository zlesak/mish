/** The first heading (else text) of `scope` in sight, below what stays at the top: what the reader's eye is on. */
export function textInSight(scope: Element): HTMLElement | undefined {
  // The header, and on a narrow screen the band of the stage.
  const line = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  const first = (selector: string) =>
    [...scope.querySelectorAll<HTMLElement>(selector)].find((element) => {
      if (element.closest('[data-stage]')) return false;
      const { top } = element.getBoundingClientRect();
      return top >= line && top < window.innerHeight;
    });
  return first('h1, h2, h3') ?? first('p, li');
}

/**
 * Keeps the reader's place while text above it changes (the choices of the landing page becoming names and back):
 * WebKit's own scroll anchoring took a wrong anchor there and jumped past the quiz, so it is off for this one change.
 * Call before the change. The function it returns is called after the next render; `changed` = that change is in it,
 * and the first heading (else text) in sight goes back where it was.
 */
export function holdPlace(): (changed: boolean) => void {
  const { style } = document.documentElement;
  style.setProperty('overflow-anchor', 'none');
  // Once the change is laid out.
  const release = () => requestAnimationFrame(() => style.removeProperty('overflow-anchor'));
  const content = document.getElementById('main-content');
  const held = content ? textInSight(content) : undefined;
  const top = held?.getBoundingClientRect().top ?? 0;
  return (changed) => {
    if (changed && held?.isConnected) {
      const moved = held.getBoundingClientRect().top - top;
      if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
    }
    release();
  };
}
