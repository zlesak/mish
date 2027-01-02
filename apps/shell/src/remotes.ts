import type { RemoteModule } from '@mish/mf-config/contract';

/**
 * The remotes of the release and where the shell mounts them. The import specifiers must be literal for Module
 * Federation; tools/guards and the unit test keep this list equal to `remoteNames` in @mish/mf-config.
 */
export const remotes = {
  models: { basePath: '/models', load: (): Promise<RemoteModule> => import('models/App') },
  chapters: { basePath: '/chapters', load: (): Promise<RemoteModule> => import('chapters/App') },
  quizzes: { basePath: '/quizzes', load: (): Promise<RemoteModule> => import('quizzes/App') },
  // #381: the course pages, a module of their own (the chapter reader keeps only the course context).
  courses: { basePath: '/courses', load: (): Promise<RemoteModule> => import('courses/App') },
} as const;
export type RemoteName = keyof typeof remotes;
/** The teacher's groups: a page of the courses remote with an item of its own in the main navigation (#1060). */
export const groupsPath = `${remotes.courses.basePath}/groups`;
export const remoteList = Object.keys(remotes) as RemoteName[];

/** The remote mounted at `pathname`, if any. */
export function remoteForPath(pathname: string): RemoteName | undefined {
  return remoteList.find((name) => {
    const { basePath } = remotes[name];
    return pathname === basePath || pathname.startsWith(`${basePath}/`);
  });
}

/**
 * MF-05: starts loading the active route's remote (remoteEntry and its expose) before React renders, in parallel with
 * the shell's own start-up. React.lazy later gets the same promise from the MF runtime cache.
 */
export function preloadActiveRemote(pathname: string): void {
  const name = remoteForPath(pathname);
  if (name) remotes[name].load().catch((error: unknown) => console.warn(`preload of remote ${name} failed`, error));
}
