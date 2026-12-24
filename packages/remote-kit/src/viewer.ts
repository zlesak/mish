import { useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  /** Teacher (MISH-ucitele). */
  isTeacher: boolean;
  isAdmin: boolean;
  /** Full-page sign-in that comes back to this URL; a failure is said on `/sign-in`. */
  signIn: () => Promise<void>;
}

export function useViewer(): Viewer {
  const { state, user, hasRole, signInFromPage } = useAuth();
  return {
    status: state.status === 'restoring' ? 'restoring' : user ? 'signed-in' : 'anonymous',
    user,
    isTeacher: hasRole('teacher'),
    isAdmin: hasRole('admin'),
    signIn: () => signInFromPage(),
  };
}

/**
 * The rule of a thing with one owner (permissions.yaml *.edit-own / *.edit-others, D1): a teacher manages their own,
 * an admin someone else's. It only decides which buttons exist; the server decides anyway.
 */
export const managesOwned = (viewer: Viewer, { ownerId }: { ownerId?: string | null }): boolean => {
  if (!viewer.user) return false;
  const own = ownerId != null && ownerId === viewer.user.id;
  return own ? viewer.isTeacher : viewer.isAdmin;
};
