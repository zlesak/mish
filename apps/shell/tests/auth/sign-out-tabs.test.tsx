// @vitest-environment jsdom
// The page's start-up and the tabs: a sign-out ends the person's other tabs, an expired session ends none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshAuth, tokensFor } from '../auth';

const channels: BroadcastChannel[] = [];
function tab() {
  const channel = new BroadcastChannel('mish-user');
  channels.push(channel);
  const heard: unknown[] = [];
  channel.onmessage = ({ data }) => heard.push(data);
  return { channel, heard };
}

afterEach(() => {
  for (const channel of channels.splice(0)) channel.close();
  sessionStorage.clear();
  document.body.removeAttribute('style');
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

async function setup() {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const page = await freshAuth(tokensFor('alice', ['teacher']));
  await page.auth.startAuth();
  return page;
}

describe('AUTH-027: signing out and the other tabs', () => {
  it('the tab that signed out tells them when Keycloak has brought it back', async () => {
    const first = await setup();
    const other = tab();
    await first.client.signOut();
    // Keycloak has not ended anything yet.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(other.heard).toEqual([]);

    window.history.replaceState(null, '', '/?state=signed-out');
    const back = await freshAuth(null);
    await back.auth.startAuth();

    await vi.waitFor(() => expect(other.heard).toEqual([{ signedOut: 'alice' }]));
    expect(window.location.search).toBe('');
    expect(back.client.getState().status).toBe('anonymous');
  });

  it('a tab that hears of it is hidden and replaced by the start page', async () => {
    const { environment } = await setup();
    tab().channel.postMessage({ signedOut: 'alice' });
    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith('/'));
    expect(document.body.style.display).toBe('none');
    expect(environment.navigate).not.toHaveBeenCalled();
    expect(environment.port.signinUrl).toHaveBeenCalledTimes(1);
  });

  it('a session that expires is not told to anybody', async () => {
    const { client, environment } = await setup();
    const other = tab();
    await client.refreshAccessToken();
    expect(client.getState().status).toBe('expired');
    client.dismissReauthentication();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(other.heard).toEqual([]);
    expect(environment.replace).not.toHaveBeenCalled();
  });
});
