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

/**
 * The flags the browser needs (`web: true`), kept in their own module so @mish/flags/web bundles only these: a
 * server-only flag (its texts included) never reaches the shared JS of every route (size.test.ts, 9 000 B gzip).
 */
export const WEB_FLAGS = {
  rum: {
    default: true,
    web: true,
    description: 'Kill switch for RUM: off = the shell sends nothing and POST /api/rum is 404.',
    issue: '#96',
    removeWhen: 'RUM has run on staging for a release without flooding the logs (M1 exit, W11/W13).',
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
  'analytics.reading-time': {
    default: true,
    web: true,
    description: 'Reading time of subchapters (T2, AN-047): off = not sent, not stored, shown as not measured.',
    issue: '#1003',
    removeWhen: 'Never: a setting of the operator.',
  },
} as const satisfies Record<string, FlagDefinition & { readonly web: true }>;

export type WebFlagName = keyof typeof WEB_FLAGS;
export type WebFlagValues = { readonly [K in WebFlagName]: boolean };

/** Typed defaults of the web flags (what the browser uses until GET /api/flags answers). */
export function webFlagDefaults(): WebFlagValues {
  return Object.fromEntries(Object.entries(WEB_FLAGS).map(([name, def]) => [name, def.default])) as WebFlagValues;
}
