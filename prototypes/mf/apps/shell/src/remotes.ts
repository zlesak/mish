import type { ComponentType } from 'react';

/** MF-03: the whole contract a remote exposes to the shell (one `./App` expose). */
export interface RemoteAppProps {
  /** route prefix the shell mounted the remote under, e.g. "/models" */
  basePath: string;
}
export interface RemoteModule {
  default: ComponentType<RemoteAppProps>;
}

export const remotes = {
  models: { basePath: '/models', load: () => import('models/App') as Promise<RemoteModule> },
  chapters: { basePath: '/chapters', load: () => import('chapters/App') as Promise<RemoteModule> },
} as const;
export type RemoteName = keyof typeof remotes;

/** Starts loading the remote of the active route right away (MF-05: preload remoteEntry of the active route). */
export function preloadActiveRemote(pathname: string) {
  for (const r of Object.values(remotes)) {
    if (pathname === r.basePath || pathname.startsWith(r.basePath + '/')) void r.load().catch(() => undefined);
  }
}
