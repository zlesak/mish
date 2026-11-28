import { ShellPage } from '../layout/ShellPage';

/** Stand-in page while the session is restored or the browser is on its way to Keycloak. */
export function AuthPending({ text }: { text: string }) {
  return (
    <ShellPage title={text} placeholder>
      <p role="status">{text}</p>
    </ShellPage>
  );
}
