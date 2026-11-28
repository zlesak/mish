import type { RemoteRoute } from '@mish/mf-config/contract';

/** Routes of the chapters remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). */
export const routes = {
  list: { path: '' },
  sample: { path: 'ukazka' },
} as const satisfies Record<string, RemoteRoute>;
