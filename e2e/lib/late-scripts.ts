// The budget specs fail on a script requested after the network went idle: code must not slip past a budget by loading
// late. One fetch is planned to be late: the shell's error card (@mish/remote-kit ErrorLayout, #1017), five seconds
// after the start, so that it weighs on no first load. On a slow machine those seconds end inside the specs' window.

/** The chunk name of `loadErrorCard` (packages/ui/src/entries/page.ts). */
export const ERROR_CARD_CHUNK = 'error-card';
const planned = new RegExp(`^/static/js/async/${ERROR_CARD_CHUNK}\\.[0-9a-f]+\\.js$`);

/** The paths requested after the first `idle` ones that nothing planned. */
export function lateScripts(requested: readonly string[], idle: number): string[] {
  return requested.slice(idle).filter((file) => !planned.test(file));
}
