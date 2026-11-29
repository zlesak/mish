import { useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router';
import { RequireRole } from './auth/RequireRole';
import { SignInPage } from './auth/SignInPage';
import { CookieNotice } from './cookies/CookieNotice';
import { NotFoundPage } from './errors/NotFoundPage';
import { createEventBus } from './events';
import { InfoPage } from './info/InfoPage';
import { LandingPage } from './landing/LandingPage';
import { NavigationFocusRequest } from './layout/navigationFocus';
import { useLinkNavigation } from './layout/useLinkNavigation';
import { pathRoles, paths } from './paths';
import { ProfilePage } from './profile/ProfilePage';
import { lazyRemotes, RemoteRoute } from './RemoteRoute';
import { remoteList, remotes } from './remotes';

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
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <CookieNotice />
    </>
  );
}
