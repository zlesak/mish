// @vitest-environment jsdom
// The card's chunk comes with the page. Fetched later, on a timer, it was a request in the middle of a settled page.
import { describe, expect, it, vi } from 'vitest';

const loadErrorCard = vi.fn(() => new Promise<never>(() => undefined));
vi.mock('@mish/ui/page', () => ({ loadErrorCard }));

describe('ErrorLayout', () => {
  it('asks for the card as soon as the page has it, not after a while', async () => {
    await import('../src/ErrorLayout');
    expect(loadErrorCard).toHaveBeenCalledOnce();
  });
});
