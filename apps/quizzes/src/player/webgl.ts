let drawsModels = false;
/**
 * Asked before any letter is offered (#720), so without the viewer's chunk: the viewer's own probe
 * (`isWebGL2Available`) would bring it. A yes is kept: a browser that lost a context may refuse one for a while.
 */
export function canDrawModels(): boolean {
  if (drawsModels) return true;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    drawsModels = !!gl;
  } catch (error) {
    console.warn('quizzes: WebGL 2 probe failed', error);
  }
  return drawsModels;
}
