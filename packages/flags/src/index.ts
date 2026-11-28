// Public API of @mish/flags shared by server and web; the SDK bindings are @mish/flags/server and @mish/flags/web.
export { FlagConfigError, parseFlagConfig } from './config.js';
export {
  defaultFlagValues,
  FLAGS,
  webFlagValues,
  type FlagDefinition,
  type FlagName,
  type FlagValues,
  type WebFlagName,
  type WebFlagValues,
} from './flags.js';
export type { FlagLogger } from './unknown-flag-hook.js';
