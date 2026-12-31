import { waitFor } from 'storybook/test';

/** The panel of an opened "?": its code comes with the first use, its place a frame after the layout. */
export async function openedPanel(help: HTMLElement): Promise<HTMLElement> {
  const panel = await waitFor(() => {
    const id = help.getAttribute('aria-controls');
    const element = id === null ? null : document.getElementById(id);
    if (!element) throw new Error('the panel of the help is not here yet');
    return element;
  });
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return panel;
}
