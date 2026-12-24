import { useAuth, type AuthUser } from '@mish/auth';

/** Who is looking at the page, as far as the UI needs it (hiding is not protection: the API checks every request). */
export interface Viewer {
  status: 'restoring' | 'anonymous' | 'signed-in';
  user: AuthUser | undefined;
  /** Teacher (MISH-ucitele): founds courses, sees drafts and the Moje / Všechny kurzy scope (PV-4). */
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
