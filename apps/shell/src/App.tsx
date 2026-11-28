import { lazy, Suspense } from 'react';
import { Link, Route, Routes } from 'react-router';
import { messages } from './messages';
import { RemoteBoundary } from './RemoteBoundary';
import { remotes } from './remotes';

const ModelsApp = lazy(remotes.models.load);

export function App() {
  return (
    <>
      <header>
        <nav>
          <Link to="/">{messages.navHome}</Link> <Link to={remotes.models.basePath}>{messages.navModels}</Link>
        </nav>
      </header>
      <main>
        <Routes>
          <Route index element={<h1>{messages.homeTitle}</h1>} />
          <Route
            path={`${remotes.models.basePath}/*`}
            element={
              <RemoteBoundary name="models">
                <Suspense fallback={<p role="status">{messages.loadingRemote}</p>}>
                  <ModelsApp basePath={remotes.models.basePath} />
                </Suspense>
              </RemoteBoundary>
            }
          />
          <Route path="*" element={<h1>{messages.notFound}</h1>} />
        </Routes>
      </main>
    </>
  );
}
