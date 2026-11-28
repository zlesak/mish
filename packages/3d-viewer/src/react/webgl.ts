/**
 * Does this browser give us a WebGL 2 context? The scene needs it (docs/nfr.md "Podporované prohlížeče"); without it
 * the viewer shows the fallback instead of an empty canvas. The probe context is released at once.
 */
export function isWebGL2Available(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch (e) {
    console.warn('WebGL 2 probe failed:', e);
    return false;
  }
}
