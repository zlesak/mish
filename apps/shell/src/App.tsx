import { useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router';
import { createEventBus } from './events';
import { NavigationFocusRequest } from './layout/navigationFocus';
import { useLinkNavigation } from './layout/useLinkNavigation';
import { HomePage } from './pages/HomePage';
import { InfoPage } from './pages/InfoPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SignInPage } from './auth/SignInPage';
import { paths } from './paths';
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
        <Route path={paths.landing} element={<HomePage />} />
        {remoteList.map((name) => (
          <Route
            key={name}
            path={`${remotes[name].basePath}/*`}
            element={<RemoteRoute name={name} remote={lazyRemotes[name]} events={events} />}
          />
        ))}
        <Route path={paths.info} element={<InfoPage />} />
        <Route path={paths.signIn} element={<SignInPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}
