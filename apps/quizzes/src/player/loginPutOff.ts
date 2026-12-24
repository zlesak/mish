import { getAuthClient } from '@mish/auth';

/** The re-login dialog was closed: any request would open it again, so what the player sends by itself waits. */
export const loginPutOff = (): boolean => {
  const state = getAuthClient().getState();
  return state.status === 'expired' && state.dismissed === true;
};
