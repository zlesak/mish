// #453: the code of the area callouts that runs only while they are on – the tracker of the dots, the area-ID pass and
// (#454) the layout of the labels with the model's outline. The scene's CalloutController loads it on demand (a chunk of
// its own), so a scene without callouts (quizzes, the plain viewer, the landing stage) does not download it; only the
// callouts' layer stays in the viewer's chunk (it gets the layout with each frame, CalloutFrame.layout).
export { CalloutTracker } from './CalloutTracker';
export { AreaIdPass } from './AreaIdPass';
// The visible areas of a pass with the model's outline in that view (#454): the scene's answer to the tracker at rest.
export { visibleAreasWithOutline as visibleAreas } from './calloutOutline';
