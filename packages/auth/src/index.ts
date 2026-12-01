// Public API of @mish/auth (MF singleton provided by the shell, MF-01): one session per page, whichever remote asks.
export { roles, type AuthUser, type Role } from './token';
export { SessionUserChangedError, type AuthState, type OidcPort, type TokenSet } from './session';
export { safeReturnTo } from './return-to';
export { describeError } from './log';
export { LOCAL_DATABASES } from './local-data';
export {
  authFetch,
  CALLBACK_PATH,
  configureAuth,
  FRAME_PATH,
  getAccessToken,
  getAuthClient,
  isSigninCallback,
  refreshAccessToken,
  startAuth,
  type AuthEnvironment,
  type AuthSettings,
} from './auth';
export { useAuth, type UseAuth } from './useAuth';
