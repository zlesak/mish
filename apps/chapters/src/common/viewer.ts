import { managesOwned, useViewer as useAnyViewer, type Viewer as AnyViewer } from '@mish/remote-kit/viewer';

/**
 * A teacher sees drafts (R35), the Stav filter and Moje / Moje koncepty (#57, #91).
 */
export interface Viewer extends AnyViewer {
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
  const viewer = useAnyViewer();
  const { user, isTeacher, isAdmin } = viewer;
  return {
    ...viewer,
    canManage: (chapter) => managesOwned(viewer, chapter),
    canEdit: (chapter) => {
      if (!user) return false;
      if (chapter.ownerId != null && chapter.ownerId === user.id) return isTeacher;
      return isAdmin || (isTeacher && chapter.myRight === 'edit');
    },
  };
}
