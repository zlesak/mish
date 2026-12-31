import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../src/form/areaColors.core', () => ({
  handleAreaColorRequest: () => Promise.reject(new Error('broken decoder')),
}));

afterEach(() => vi.unstubAllGlobals());

it('a check that rejects is answered to the page as an error', async () => {
  const postMessage = vi.fn();
  const scope: { onmessage?: (event: { data: unknown }) => void; postMessage: typeof postMessage } = { postMessage };
  vi.stubGlobal('self', scope);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await import('../../src/form/areaColors.worker');
  scope.onmessage?.({ data: {} });
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ error: 'broken decoder' }));
});
