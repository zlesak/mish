/**
 * NAV-008: how many models (published and with files, like `getPublishedModels`) are published, only the number (the public summary of the landing page). A port of its own,
 * not a method of `ModelsPublicApi`, so the fakes of that API in other modules' tests stay as they are; no authorization.
 */
export abstract class ModelsPublishedCount {
  abstract countPublished(): Promise<number>;
}
