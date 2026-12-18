import { QueryClient } from '@tanstack/react-query';
import { queryDefaults } from '@mish/api-client';

/**
 * The one QueryClient of the page (DS-01): the shell's and every remote's queries (@tanstack/react-query is an MF
 * singleton and only the shell renders a QueryClientProvider). A query is not retried when the API refused it (4xx but
 * 408/429), a 401 included, so a refused page shows its error after one request and a dismissed re-login is not asked
 * again (#410). Mutations keep TanStack's default: no retry.
 */
export const createQueryClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { ...queryDefaults, queries: { ...queryDefaults.queries } } });
