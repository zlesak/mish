import { getAuthClient, useAuth, type AuthUser } from '@mish/auth';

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
  /**
   * May change the chapter's content, import into it and restore its history: whoever may manage it, and a teacher
   * who is its co-author (`myRight: 'edit'`, ADR 0010 R106). A co-author never publishes, deletes or manages access
   * (O1, O4), so those stay behind `canManage`.
   */
  canEdit: (chapter: { ownerId?: string | null; myRight?: string | null }) => boolean;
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
    canEdit: (chapter) => {
      if (!user) return false;
      if (chapter.ownerId != null && chapter.ownerId === user.id) return isTeacher;
      return isAdmin || (isTeacher && chapter.myRight === 'edit');
    },
  };
}

/** Whether `userId` is still the one signed in; for what an ended page says later, when its hooks no longer run. */
export function isSignedIn(userId: string | undefined): boolean {
  const state = getAuthClient().getState();
  return 'user' in state && state.user.id === userId;
}
