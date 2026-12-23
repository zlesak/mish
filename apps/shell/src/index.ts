// Async boundary: shared singletons are negotiated by the MF runtime before any app code runs.
import('./bootstrap').catch((error: unknown) => {
  console.error('the app did not start', error);
  // Told to page-init.js, which says it on the page.
  window.dispatchEvent(new Event('mish:unstarted'));
});
