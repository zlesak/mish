/** The height the save bar takes at the bottom of the window while it sticks (set by `SaveBar` on the root). */
export const SAVE_BAR_HEIGHT_VAR = '--mish-save-bar-height';

/**
 * Pixels at the bottom of the window that the shell's cookie strip (#661) and the save bar cover: for code that scrolls
 * on its own and so does not see the page's scroll padding.
 */
export function bottomInset(): number {
  const { style } = document.documentElement;
  const of = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
  return of('--mish-cookie-bar-height') + of(SAVE_BAR_HEIGHT_VAR);
}
