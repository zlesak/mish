import { OpenFeature, TypedInMemoryProvider, type Client } from '@openfeature/server-sdk';
import { webFlagValues, type FlagName, type FlagValues, type WebFlagValues } from './flags.js';
import { unknownFlagHook, type FlagLogger } from './unknown-flag-hook.js';

export interface ServerFlags {
  /** OpenFeature evaluation; an unknown name returns false and logs a warning. */
  isEnabled(name: FlagName): Promise<boolean>;
  /** What GET /api/flags returns: the same for every caller. */
  webValues(): WebFlagValues;
  readonly client: Client;
}

/** OpenFeature domain of the app's flags (keeps them apart from any other provider in the process). */
export const SERVER_FLAGS_DOMAIN = 'mish';

/**
 * Binds the OpenFeature server SDK to the values from the release configuration (R22: provider from configuration;
 * a Mongo provider for the pilot group, #103, would replace only this function).
 */
export async function createServerFlags(
  values: FlagValues,
  logger: FlagLogger,
  domain: string = SERVER_FLAGS_DOMAIN,
): Promise<ServerFlags> {
  const provider = new TypedInMemoryProvider(
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        {
          variants: { on: true, off: false },
          defaultVariant: value ? ('on' as const) : ('off' as const),
          disabled: false,
        },
      ]),
    ),
  );
  await OpenFeature.setProviderAndWait(domain, provider);
  const client = OpenFeature.getClient(domain);
  client.addHooks(unknownFlagHook(logger));
  return {
    client,
    isEnabled: (name) => client.getBooleanValue(name, false),
    webValues: () => webFlagValues(values),
  };
}
