import type { ViewerController } from '../scene/ViewerController';

/**
 * The one place "Zaměřit oblast" (panel button, key O) reaches the scene (#268). It calls the controller's
 * `focusSelectedArea` (#273): the camera flies back to the highlighted area's kept focus – target on its surface, mean
 * normal, distance for the current view, occlusion checked – without re-applying the highlight.
 *
 * @returns whether there was an area to focus (synchronous, so the key can be marked handled at once)
 */
export function focusSelectedArea(
  controller: Pick<ViewerController, 'focusSelectedArea'> | null,
  modelId: string | null,
  area: { textureId: string; color: string } | null,
): boolean {
  if (!controller || !modelId || !area) return false;
  void controller.focusSelectedArea();
  return true;
}
