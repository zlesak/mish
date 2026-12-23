// What the shell provides to every app as the shared `@tanstack/react-query` singleton (MF-01): only what the apps and
// packages use, because a shared module is not tree-shaken. tools/guards/tests/shared-surface.test.ts keeps it exact.
export {
  keepPreviousData,
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '../../node_modules/@tanstack/react-query/build/modern/index.js';
