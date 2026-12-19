// #453: the code of the area callouts that runs only while they are on – the tracker of the dots and the area-ID pass.
// ThreeJSScene loads it on demand (a chunk of its own), so a scene without callouts (quizzes, the plain viewer, the
// landing stage) does not download it; the callouts' layer and layout stay in the viewer's chunk.
export { CalloutTracker } from './CalloutTracker';
export { AreaIdPass, visibleAreas } from './AreaIdPass';
