// @vitest-environment jsdom
// The landing page's own file: rendered at once when bootstrap has it already (the pre-rendered markup gives way to
// the page, never to a loading page), behind a placeholder otherwise, and a failed page when it does not come.
import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const file = vi.hoisted(() => ({ fails: false }));
vi.mock('../../src/landing/LandingPage', () => {
  if (file.fails) throw new Error('Loading chunk failed.');
  return { LandingPage: () => <h1>landing</h1> };
});
vi.mock('../../src/errors/PartFailed', async () => {
  const { lazy } = await import('react');
  return {
    PageFailed: () => <p role="alert">failed page</p>,
    lazyOr: (load: () => Promise<never>, Failed: () => null) => lazy(() => load().catch(() => ({ default: Failed }))),
  };
});

afterEach(cleanup);

const open = async () => {
  const { Landing, loadLanding } = await import('../../src/landing/load');
  const show = () =>
    render(
      <Suspense fallback={<p>waiting</p>}>
        <Landing />
      </Suspense>,
    );
  return { show, loadLanding };
};

it('a file that does not come is a failed page', async () => {
  file.fails = true;
  vi.resetModules();
  (await open()).show();
  expect((await screen.findByRole('alert')).textContent).toBe('failed page');
});

it('waits for its file, and shows the page at once when the file is here', async () => {
  file.fails = false;
  vi.resetModules();
  const first = await open();
  first.show();
  expect(screen.getByText('waiting')).toBeDefined();
  expect(await screen.findByRole('heading')).toBeDefined();
  cleanup();
  vi.resetModules();
  const second = await open();
  await second.loadLanding();
  second.show();
  expect(screen.getByRole('heading').textContent).toBe('landing');
});
