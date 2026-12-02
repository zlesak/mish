/**
 * The typed list of feature flags (D4, PR-02). A flag hides an unfinished feature or switches one off; it is
 * temporary and is deleted with its code once `removeWhen` holds. Values come from the release configuration
 * (`FEATURE_FLAGS`, ADR 0004 R22); the human-readable list of active flags is docs/feature-flags.md.
 */
export interface FlagDefinition {
  readonly default: boolean;
  /** true = the browser needs it; GET /api/flags returns it to everyone, so it must not be secret. */
  readonly web: boolean;
  readonly description: string;
  /** Issue that owns the flag. */
  readonly issue: `#${number}`;
  /** When the flag (and the switched-off path) is removed. */
  readonly removeWhen: string;
}

export const FLAGS = {
  rum: {
    default: true,
    web: true,
    description: 'Kill switch for RUM: off = the shell sends nothing and POST /api/rum is 404.',
    issue: '#96',
    removeWhen: 'RUM has run on staging for a release without flooding the logs (M1 exit, W11/W13).',
  },
  'models.conversion': {
    default: true,
    web: false,
    description:
      'Kill switch for the CONVERT step of model-processing (OBJ/GLB → GLB with Meshopt, ADR 0005 R28/R29): off = models are served as uploaded, viewerFileId stays null.',
    issue: '#140',
    removeWhen: 'Conversion has run on staging for a release without a failed or slow processing (M2 exit, M2-14).',
  },
  'chapters.moodle-import': {
    default: true,
    web: true,
    description:
      'Kill switch for the Moodle import (#25, #115): off = POST /api/chapters/imports/moodle is 404 and the chapters remote hides "Importovat z Moodle".',
    issue: '#115',
    removeWhen:
      'The import has run on staging for a release with real Moodle exports and no archive incident (M2 exit + 1 release).',
  },
  'analytics.client': {
    default: false,
    web: true,
    description: 'Browser learning events (T2, ADR 0008 R74): off = no collector, nothing sent.',
    issue: '#33',
    removeWhen: 'DPO approval (#110) + one semester without incident.',
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagName = keyof typeof FLAGS;
export type FlagValues = { readonly [K in FlagName]: boolean };
export type WebFlagName = { [K in FlagName]: (typeof FLAGS)[K]['web'] extends true ? K : never }[FlagName];
export type WebFlagValues = { readonly [K in WebFlagName]: boolean };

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
