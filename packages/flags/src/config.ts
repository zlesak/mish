import { z } from 'zod';
import { defaultFlagValues, FLAGS, type FlagName, type FlagValues } from './flags.js';

export class FlagConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.name = 'FlagConfigError';
  }
}

const flagNames = Object.keys(FLAGS) as FlagName[];

/** Strict: an unknown key is a typo or a removed flag, both mean the release config is wrong (KD-05). */
const configSchema = z.strictObject(
  Object.fromEntries(flagNames.map((name) => [name, z.boolean().optional()])) as Record<
    FlagName,
    z.ZodOptional<z.ZodBoolean>
  >,
);

/**
 * Reads `FEATURE_FLAGS` (a JSON object `{"<flag>": <value>}`); missing flags keep their default. Throws
 * FlagConfigError naming the variable and the bad key, so the app refuses to start (KD-05).
 */
export function parseFlagConfig(raw: string | undefined): FlagValues {
  if (raw === undefined || raw.trim() === '') return defaultFlagValues();
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new FlagConfigError(['FEATURE_FLAGS: not valid JSON']);
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    throw new FlagConfigError(
      parsed.error.issues.map((i) => {
        return `FEATURE_FLAGS${i.path.length > 0 ? `.${i.path.join('.')}` : ''}: ${i.message}`;
      }),
    );
  }
  const values: Record<string, boolean> = { ...defaultFlagValues() };
  for (const [name, value] of Object.entries(parsed.data)) if (value !== undefined) values[name] = value;
  return values as FlagValues;
}
