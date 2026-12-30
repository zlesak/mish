// Public API of @mish/auth (MF singleton provided by the shell, MF-01): one session per page, whichever remote asks.
export { roles, type AuthUser, type Role } from './token';
export { SessionUserChangedError, SignInServiceError, type AuthState, type OidcPort, type TokenSet } from './session';
export { focusSignin } from './browser';
export { browserStorage, canSignIn } from './storage';
export { safeReturnTo } from './return-to';
export { describeError } from './log';
export {
  findQueuedAnswers,
  isQueueExpired,
  LOCAL_DATABASES,
  QUEUE_MAX_AGE_MS,
  QUEUE_STORE,
  QUEUE_TOLERANCE_MS,
  type StoredAnswers,
} from './local-data';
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
