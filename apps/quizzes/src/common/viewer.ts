import { managesOwned, useViewer as useAnyViewer, type Viewer as AnyViewer } from '@mish/remote-kit/viewer';

export interface Viewer extends AnyViewer {
  /**
   * May edit, publish and delete the quiz (permissions.yaml quiz.edit-own/-others, D1): a teacher their own quiz, an
   * admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (quiz: { ownerId?: string | null }) => boolean;
}

export function useViewer(): Viewer {
  const viewer = useAnyViewer();
  return { ...viewer, canManage: (quiz) => managesOwned(viewer, quiz) };
}
