// Fixture shell: global CSS (tokens) once, the one ToastRegion, and the remote page. It renders no other @mish/ui
// component itself, so everything else on the page comes from what the remote consumes.
import '@mish/ui/global.css';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastRegion } from '@mish/ui/toast';
import { texts } from '../texts';

const ButtonPage = lazy(() => import('fixture_remote/ButtonPage'));
// ?page=listing: a typical listing route that brings its own Page template (header, main, footer).
const ListingPage = lazy(() => import('fixture_remote/ListingPage'));
// ?page=listing-plain: the same route without the header user menu.
const ListingPagePlain = lazy(() => import('fixture_remote/ListingPagePlain'));
// ?page=listing-filter: the plain listing with the filter bar (M2-3).
const ListingFilterPage = lazy(() => import('fixture_remote/ListingFilterPage'));
const route = new URLSearchParams(location.search).get('page');

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <Suspense fallback={null}>
      {route === 'listing' ? (
        <ListingPage />
      ) : route === 'listing-plain' ? (
        <ListingPagePlain />
      ) : route === 'listing-filter' ? (
        <ListingFilterPage />
      ) : (
        <main>
          <h1>{texts.title}</h1>
          <ButtonPage />
        </main>
      )}
    </Suspense>
    <ToastRegion label={texts.region} closeLabel={texts.close} />
  </StrictMode>,
);
