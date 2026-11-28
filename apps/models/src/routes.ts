import type { RemoteRoute } from '@mish/mf-config/contract';

/** Id of the sample model until the models API (#23); its file is in sample.ts (kept out of here: e2e reads this). */
export const SAMPLE_MODEL_ID = 'ukazka';

/** Routes of the models remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). */
export const routes = {
  list: { path: '' },
  create: { path: 'novy', role: 'teacher' },
  detail: { path: ':modelId', example: SAMPLE_MODEL_ID },
} as const satisfies Record<string, RemoteRoute>;
