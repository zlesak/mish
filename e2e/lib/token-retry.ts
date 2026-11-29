// The password grant of the e2e API clients (lib/api.ts `apiAs`), separate so its retry rule has a unit test.

/** What the grant needs from a response (Playwright's APIResponse fits). */
export interface GrantResponse {
  status(): number;
  text(): Promise<string>;
}

/**
 * Asks for a token and retries only Keycloak's 400 of simultaneous grants of one user (parallel workers), at most
 * `attempts` times with a short back-off. Any other answer – 401 wrong credentials, a brute-force lockout – fails at
 * once with Keycloak's body, so a bad credential never piles up failed logins (DEVCR-M2-8 MINOR 4).
 */
export async function grantWithRetry(
  user: string,
  grant: () => Promise<GrantResponse>,
  attempts = 3,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const response = await grant();
    const body = await response.text();
    if (response.status() === 200) return (JSON.parse(body) as { access_token: string }).access_token;
    if (response.status() !== 400 || attempt >= attempts)
      throw new Error(`token for ${user}: HTTP ${response.status()} ${body}`);
    await wait(250 * attempt);
  }
}
