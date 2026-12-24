import { useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  /** Teacher (MISH-ucitele): sees drafts, the Stav filter and Moje / Moje koncepty (#57, #91). */
  isTeacher: boolean;
  isAdmin: boolean;
  /** Full-page sign-in that comes back to this URL; a failure is said on `/sign-in`. */
  signIn: () => Promise<void>;
  /**
   * May edit, publish and delete the quiz (permissions.yaml quiz.edit-own/-others, D1): a teacher their own quiz, an
   * admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (quiz: { ownerId?: string | null }) => boolean;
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
    canManage: (quiz) => {
      if (!user) return false;
      const own = quiz.ownerId != null && quiz.ownerId === user.id;
      return own ? isTeacher : isAdmin;
    },
  };
}
