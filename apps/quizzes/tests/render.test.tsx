// @vitest-environment jsdom
// The helpers of tests/render.tsx: `goTo` belongs to the router that is on the screen.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { currentLocation, goTo, loadI18n, remote } from './render';

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('erik-sub', ['student'], 'erik')).restore();
  i18n = await loadI18n();
  // The pages only have to appear: every request is refused.
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
}, 60_000);
afterEach(() => cleanup());

// A page loaded for the first time is committed after render() has returned, and a test that waits for it goes on as
// soon as it is in the DOM, which can be before React has run the passive effects of that commit.
it('goTo is the new router’s as soon as its page is in the DOM', async () => {
  render(remote(i18n, '/quizzes'));
  await screen.findByRole('heading', { level: 1 });
  cleanup();
  const previous = goTo;

  // Asked in the observer's callback: after the commit, before any further task.
  const atFirstSight = new Promise<typeof goTo>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-location]')) return;
      observer.disconnect();
      resolve(goTo);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  render(remote(i18n, '/quizzes/results'));
  expect(document.querySelector('[data-location]')).toBeNull();

  expect(await atFirstSight).not.toBe(previous);
  expect(currentLocation()).toBe('/quizzes/results');
});
