/**
 * The browser's store, or undefined where the site may not keep data: then the getter on `window` itself throws (#841).
 * Its calls can still throw (a full quota).
 */
export function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return window[kind];
  } catch {
    return undefined;
  }
}

/**
 * Whether a sign-in can work here: the way back from Keycloak needs its state in sessionStorage, and Keycloak itself
 * needs cookies. Without them nothing is kept anywhere else instead.
 */
export function canSignIn(): boolean {
  try {
    window.sessionStorage.setItem('mish.probe', '');
    window.sessionStorage.removeItem('mish.probe');
    return navigator.cookieEnabled !== false;
  } catch {
    return false;
  }
}
