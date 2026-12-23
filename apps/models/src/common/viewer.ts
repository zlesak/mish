import { getAuthClient, useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  isTeacher: boolean;
  isAdmin: boolean;
  /** Full-page sign-in that comes back to this URL. */
  signIn: () => Promise<void>;
  /**
   * May edit, publish and delete the model (permissions.yaml model.edit-own/-others, D1): a teacher their own model,
   * an admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (model: { ownerId?: string | null }) => boolean;
}

export function useViewer(): Viewer {
  const { state, user, hasRole, signIn } = useAuth();
  const isTeacher = hasRole('teacher');
  const isAdmin = hasRole('admin');
  return {
    status: state.status === 'restoring' ? 'restoring' : user ? 'signed-in' : 'anonymous',
    user,
    isTeacher,
    isAdmin,
    signIn: () => signIn(),
    canManage: (model) => {
      if (!user) return false;
      const own = model.ownerId != null && model.ownerId === user.id;
      return own ? isTeacher : isAdmin;
    },
  };
}

/** Whether `userId` is still the one signed in; for what an ended page says later, when its hooks no longer run. */
export function isSignedIn(userId: string | undefined): boolean {
  const state = getAuthClient().getState();
  return 'user' in state && state.user.id === userId;
}
