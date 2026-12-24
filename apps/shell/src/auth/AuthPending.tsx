import { ShellPage } from '../layout/ShellPage';

/**
 * Stand-in page while the session is restored or the browser is on its way to Keycloak. Its h1 is a real h1, so
 * `data-loading` says it is not the page yet (#483, as PageLoading).
 */
export function AuthPending({ text }: { text: string }) {
  return (
    <ShellPage title={text} placeholder saysSignInOutage>
      <p role="status" data-loading="">
        {text}
      </p>
    </ShellPage>
  );
}
