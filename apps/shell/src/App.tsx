import { lazy, Suspense, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { RequireRole } from './auth/RequireRole';
import { SignInPage } from './auth/SignInPage';
import { CookieNotice } from './cookies/CookieNotice';
import { NotFoundPage } from './errors/NotFoundPage';
import { createEventBus } from './events';
import { InfoPage } from './info/InfoPage';
import { LandingPage } from './landing/LandingPage';
import { NavigationFocusRequest } from './layout/navigationFocus';
import { useLinkNavigation } from './layout/useLinkNavigation';
import { legacyPaths, pathRoles, paths } from './paths';
import { ShellPage } from './layout/ShellPage';
import { ProfilePage } from './profile/ProfilePage';
import { lazyRemotes, RemoteRoute } from './RemoteRoute';
import { remoteList, remotes } from './remotes';
import { TourGate } from './tour/TourGate';

// The documentation is its own chunk, never part of the shell's entry (R37, 80 kB).
const DocsRoutes = lazy(() => import('./docs/DocsRoutes'));
// So is the overview after sign-in (R54): its chunk (the API client of three modules) loads only for signed-in users.
const DashboardPage = lazy(() => import('./dashboard/DashboardPage'));

/** Placeholder of a lazy shell page while its chunk loads (the real page takes the focus, not this one). */
function DocsLoading() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.loading')} placeholder>
      <p role="status">{t('remote.loading')}</p>
    </ShellPage>
  );
}

// Public like the "?" in the header: a guide without roles is for everyone, also before sign-in (DOC-002); the guides
// for a role are listed only to users who have it (DOC-003).
const docs = (
  <Suspense fallback={<DocsLoading />}>
    <DocsRoutes />
  </Suspense>
);

/** Routes of the shell: its own pages and every remote under its base path (routing through the URL, DS-02). */
export function App() {
  const [events] = useState(createEventBus);
  useLinkNavigation(useNavigate());
  return (
    <>
      <NavigationFocusRequest />
      <Routes>
        <Route path={paths.landing} element={<LandingPage />} />
        {remoteList.map((name) => (
          <Route
            key={name}
            path={`${remotes[name].basePath}/*`}
            element={<RemoteRoute name={name} remote={lazyRemotes[name]} events={events} />}
          />
        ))}
        <Route path={paths.info} element={<InfoPage />} />
        <Route path={paths.signIn} element={<SignInPage />} />
        <Route
          path={paths.profile}
          element={
            <RequireRole role={pathRoles[paths.profile]}>
              <ProfilePage />
            </RequireRole>
          }
        />
        <Route
          path={paths.dashboard}
          element={
            <RequireRole role={pathRoles[paths.dashboard]}>
              <Suspense fallback={<DocsLoading />}>
                <DashboardPage />
              </Suspense>
            </RequireRole>
          }
        />
        <Route path={paths.docs} element={docs} />
        <Route path={paths.docsGuide} element={docs} />
        <Route path={legacyPaths.administration} element={<Navigate to={remotes.chapters.basePath} replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <CookieNotice />
      {/* #456: next to the routes, so the guided tour outlives the pages it walks through. */}
      <TourGate />
    </>
  );
}
