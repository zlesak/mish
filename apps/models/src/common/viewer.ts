import { managesOwned, useViewer as useAnyViewer, type Viewer as AnyViewer } from '@mish/remote-kit/viewer';

export interface Viewer extends AnyViewer {
  /**
   * May edit, publish and delete the model (permissions.yaml model.edit-own/-others, D1): a teacher their own model,
   * an admin someone else's. The buttons exist only for them; the server decides anyway.
   */
  canManage: (model: { ownerId?: string | null }) => boolean;
}

export function useViewer(): Viewer {
  const viewer = useAnyViewer();
  return { ...viewer, canManage: (model) => managesOwned(viewer, model) };
}
