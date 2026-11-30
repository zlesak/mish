import { useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  /** Teacher (MISH-ucitele): sees drafts (R35), the Stav filter and Moje / Moje koncepty (#57, #91). */
  isTeacher: boolean;
  isAdmin: boolean;
  /** Full-page sign-in that comes back to this URL. */
  signIn: () => Promise<void>;
  /**
   * May edit, publish and delete the chapter (permissions.yaml chapter.edit-own/-others, D1): a teacher their own
   * chapter, an admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (chapter: { ownerId?: string | null }) => boolean;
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
    canManage: (chapter) => {
      if (!user) return false;
      const own = chapter.ownerId != null && chapter.ownerId === user.id;
      return own ? isTeacher : isAdmin;
    },
  };
}
