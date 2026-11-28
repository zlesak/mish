import type { ComponentType } from 'react';

/** MF-03: the whole contract a remote exposes to the shell (one `./App` expose). */
export interface RemoteAppProps {
  /** Route prefix the shell mounted the remote under, e.g. "/models". */
  basePath: string;
}
export interface RemoteModule {
  default: ComponentType<RemoteAppProps>;
}

export const remotes = {
  models: { basePath: '/models', load: (): Promise<RemoteModule> => import('models/App') },
} as const;
export type RemoteName = keyof typeof remotes;

/** The remote mounted at `pathname`, if any. */
export function remoteForPath(pathname: string): RemoteName | undefined {
  return (Object.keys(remotes) as RemoteName[]).find((name) => {
    const { basePath } = remotes[name];
    return pathname === basePath || pathname.startsWith(`${basePath}/`);
  });
}

/** Starts loading the remote of the active route right away (MF-05: preload remoteEntry of the active route). */
export function preloadActiveRemote(pathname: string): void {
  const name = remoteForPath(pathname);
  if (name) remotes[name].load().catch((error: unknown) => console.warn(`preload of remote ${name} failed`, error));
}
