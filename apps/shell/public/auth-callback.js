/* global window */
// Callback page of the hidden-frame session restore and the re-login popup (@mish/auth, ADR 0004 R16). It hands its
// URL (code + state) to the app window that opened it, only to this origin, and drops the code from its own address
// and history right away. It stores nothing and logs nothing; the app exchanges the code (PKCE) and closes the window.
(function () {
  var url = window.location.href;
  var target = window.parent !== window ? window.parent : window.opener;
  window.history.replaceState(null, '', window.location.pathname);
  if (target) target.postMessage({ type: 'mish:auth-callback', url: url }, window.location.origin);
})();
