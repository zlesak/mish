// @vitest-environment jsdom
// The async boundary of the shell: an app whose code cannot be loaded says so to page-init.js (#647).
import { expect, it, vi } from 'vitest';

vi.mock('../src/bootstrap', () => {
  throw new Error('Loading CSS chunk 4 failed.');
});

it('gives up the start out loud', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const heard = vi.fn();
  window.addEventListener('mish:unstarted', heard);
  await import('../src/index' as string); // a script, not a module to TypeScript
  await vi.waitFor(() => expect(heard).toHaveBeenCalledOnce());
  expect(error).toHaveBeenCalled();
});
