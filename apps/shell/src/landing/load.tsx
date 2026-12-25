// The landing page is a file of its own: no other page needs it, and it was on every one of them (nfr.md: the shell's
// own code). Its pre-rendered markup stands until it is here (bootstrap.tsx waits for it before the first render), so
// nothing on `/` gives way to a loading page.
import { createElement, useState, type ComponentType } from 'react';
import { lazyOr, PageFailed } from '../errors/PartFailed';

let loaded: ComponentType | undefined;

export const loadLanding = () =>
  import('./LandingPage').then((m) => {
    loaded = m.LandingPage;
    return { default: m.LandingPage as ComponentType<object> };
  });

const Later = lazyOr<object>(loadLanding, PageFailed);

/** At once when the file is here already; the same component for the whole visit, so nothing is mounted twice. */
export function Landing() {
  const [here] = useState(() => loaded);
  return here ? createElement(here) : <Later />;
}
