// What the shell provides to every app as the shared `react-router` singleton (MF-01). A shared module is not
// tree-shaken, so providing the package's index would ship the whole router (data routers, forms, fetchers, SSR and
// RSC code) on every route; this entry re-exports only what the apps use. The guard in react-router-surface.test.ts
// keeps it equal to the imports of the apps (a symbol missing here would be `undefined` in a remote at run time).
export {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  UNSAFE_RouteContext,
  useLocation,
  useNavigationType,
  useNavigate,
  useParams,
  useResolvedPath,
  useSearchParams,
} from '../../node_modules/react-router/dist/production/index.js';
