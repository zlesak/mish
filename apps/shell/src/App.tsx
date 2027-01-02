import { useEffect, useState } from 'react';
import { Navigate, Route, useNavigate } from 'react-router';
import { RequireRole } from './auth/RequireRole';
import { SignInPage } from './auth/SignInPage';
import { CookieNotice } from './cookies/CookieNotice';
import { NotFoundPage } from './errors/NotFoundPage';
import { lazyOr, PageFailed } from './errors/PartFailed';
import { createEventBus } from './events';
import { Landing, loadLanding } from './landing/load';
import { NavigationFocusRequest } from './layout/navigationFocus';
import { holdPlaceOverReload } from './layout/place';
import { useRenderedLocation } from './layout/renderedLocation';
import { SteppedRoutes } from './layout/SlowStep';
import { useLinkNavigation } from './layout/useLinkNavigation';
import { legacyPaths, pathRoles, paths } from './paths';
import { lazyRemotes, RemoteRoute } from './RemoteRoute';
import { remoteList, remotes } from './remotes';
import { pageTexts, WithTexts } from './texts';
import { TourGate } from './tour/TourGate';

// The documentation is its own chunk, never part of the shell's entry (R37, 80 kB).
const DocsRoutes = lazyOr(() => import('./docs/DocsRoutes'), PageFailed);
// So is the overview after sign-in (R54): its chunk (the API client of three modules) loads only for signed-in users.
const DashboardPage = lazyOr(() => import('./dashboard/DashboardPage'), PageFailed);
// And the profile (#666).
const loadProfile = () => import('./profile/ProfilePage');
const ProfilePage = lazyOr<object>(() => loadProfile().then((m) => ({ default: m.ProfilePage })), PageFailed);

// The admin's search for a person and a person's page (#1061): one chunk, only for who opens them.
const loadPeople = () => import('./people/PeoplePage');
const PeoplePage = lazyOr<object>(() => loadPeople().then((m) => ({ default: m.PeoplePage })), PageFailed);
const loadPerson = () => import('./people/PersonPage');
const PersonPage = lazyOr<object>(() => loadPerson().then((m) => ({ default: m.PersonPage })), PageFailed);

// The admin's summary of use (#1061).
const loadUsage = () => import('./usage/UsagePage');
const UsagePage = lazyOr<object>(() => loadUsage().then((m) => ({ default: m.UsagePage })), PageFailed);

// And the information page with its contents: no other page needs them (bootstrap.tsx starts it early on `/info`).
// No page has a loading boundary of its own: the one above the routes (SlowStep.tsx) keeps the page before it until the
// page is there (#827).
const loadInfo = () => import('./info/InfoPage');
const InfoPage = lazyOr<object>(() => loadInfo().then((m) => ({ default: m.InfoPage })), PageFailed);

/** Routes of the shell: its own pages and every remote under its base path (routing through the URL, DS-02). */
export function App() {
  const [events] = useState(createEventBus);
  useLinkNavigation(useNavigate());
  // #483: the location this commit shows, for the e2e suite's settle() (the URL changes before the page does).
  useRenderedLocation();
  // #772: the place a reload left, once the application has taken over the pre-rendered markup.
  useEffect(() => holdPlaceOverReload(), []);
  return (
    <>
      <NavigationFocusRequest />
      <SteppedRoutes>
        <Route
          path={paths.landing}
          element={
            <WithTexts namespaces={pageTexts(paths.landing)} code={loadLanding}>
              <Landing />
            </WithTexts>
          }
        />
        {remoteList.map((name) => (
          <Route
            key={name}
            path={`${remotes[name].basePath}/*`}
            element={<RemoteRoute name={name} remote={lazyRemotes[name]} events={events} />}
          />
        ))}
        <Route
          path={paths.info}
          element={
            <WithTexts namespaces={pageTexts(paths.info)} code={loadInfo}>
              <InfoPage />
            </WithTexts>
          }
        />
        <Route path={paths.signIn} element={<SignInPage />} />
        <Route
          path={paths.profile}
          element={
            <RequireRole role={pathRoles[paths.profile]}>
              <WithTexts namespaces={pageTexts(paths.profile)} code={loadProfile}>
                <ProfilePage />
              </WithTexts>
            </RequireRole>
          }
        />
        <Route
          path={paths.people}
          element={
            <RequireRole role={pathRoles[paths.people]}>
              <WithTexts namespaces={pageTexts(paths.people)} code={loadPeople}>
                <PeoplePage />
              </WithTexts>
            </RequireRole>
          }
        />
        <Route
          path={paths.person}
          element={
            <RequireRole role={pathRoles[paths.person]}>
              <WithTexts namespaces={pageTexts(paths.person)} code={loadPerson}>
                <PersonPage />
              </WithTexts>
            </RequireRole>
          }
        />
        <Route
          path={paths.useSummary}
          element={
            <RequireRole role={pathRoles[paths.useSummary]}>
              <WithTexts namespaces={pageTexts(paths.useSummary)} code={loadUsage}>
                <UsagePage />
              </WithTexts>
            </RequireRole>
          }
        />
        <Route
          path={paths.dashboard}
          element={
            <RequireRole role={pathRoles[paths.dashboard]}>
              <DashboardPage />
            </RequireRole>
          }
        />
        {/* Public like the "?" in the header: a guide without roles is for everyone, also before sign-in (DOC-002); the
            guides for a role are listed only to users who have it (DOC-003). */}
        <Route path={paths.docs} element={<DocsRoutes />} />
        <Route path={paths.docsGuide} element={<DocsRoutes />} />
        <Route path={legacyPaths.administration} element={<Navigate to={remotes.chapters.basePath} replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </SteppedRoutes>
      <CookieNotice />
      {/* #456: next to the routes, so the guided tour outlives the pages it walks through. */}
      <TourGate />
    </>
  );
}
