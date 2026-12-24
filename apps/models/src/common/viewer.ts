import { useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  isTeacher: boolean;
  isAdmin: boolean;
  /** Full-page sign-in that comes back to this URL; a failure is said on `/sign-in`. */
  signIn: () => Promise<void>;
  /**
   * May edit, publish and delete the model (permissions.yaml model.edit-own/-others, D1): a teacher their own model,
   * an admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (model: { ownerId?: string | null }) => boolean;
}

export function useViewer(): Viewer {
  const { state, user, hasRole, signInFromPage } = useAuth();
  const isTeacher = hasRole('teacher');
  const isAdmin = hasRole('admin');
  return {
    status: state.status === 'restoring' ? 'restoring' : user ? 'signed-in' : 'anonymous',
    user,
    isTeacher,
    isAdmin,
    signIn: () => signInFromPage(),
    canManage: (model) => {
      if (!user) return false;
      const own = model.ownerId != null && model.ownerId === user.id;
      return own ? isTeacher : isAdmin;
    },
  };
}
