// Stand-in for @mish/3d-viewer in the build-time render of the landing page (rsbuild.prerender.config.ts): the stage
// loads the viewer in the browser after the page has loaded, never while rendering, so the Node bundle carries none of it.
export const StageViewer = () => null;
