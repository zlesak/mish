import { WEB_FLAGS, type FlagDefinition, type WebFlagValues } from './web-flags.js';

export type { FlagDefinition, WebFlagName, WebFlagValues } from './web-flags.js';

/**
 * The full typed list: the web flags (web-flags.ts) and the server-only ones (`web: false`), which only the server and
 * the configuration parser load. The human-readable list is docs/feature-flags.md.
 */
export const FLAGS = {
  ...WEB_FLAGS,
  'models.conversion': {
    default: true,
    web: false,
    description:
      'Kill switch for the CONVERT step of model-processing (OBJ/GLB → GLB with Meshopt, ADR 0005 R28/R29): off = models are served as uploaded, viewerFileId stays null.',
    issue: '#140',
    removeWhen: 'Conversion has run on staging for a release without a failed or slow processing (M2 exit, M2-14).',
  },
  'analytics.collect': {
    default: false,
    web: false,
    description: 'Learning analytics collection (R74): off = no learning events, ingest 404.',
    issue: '#30',
    removeWhen: 'DPO approval + one semester in production.',
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagName = keyof typeof FLAGS;
export type FlagValues = { readonly [K in FlagName]: boolean };

const flagNames = Object.keys(FLAGS) as FlagName[];

export function defaultFlagValues(): FlagValues {
  return Object.fromEntries(flagNames.map((name) => [name, FLAGS[name].default])) as FlagValues;
}

/** The values the browser gets (GET /api/flags): only flags with `web: true`, nothing per user. */
export function webFlagValues(values: FlagValues): WebFlagValues {
  return Object.fromEntries(
    flagNames.filter((name) => FLAGS[name].web).map((name) => [name, values[name]]),
  ) as WebFlagValues;
}
