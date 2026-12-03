/**
 * NAV-008: how many chapters (state `published`, any access grant) are published, only the number (the public summary of the landing page). A port of its own,
 * not a method of `ChaptersPublicApi`, so the fakes of that API in other modules' tests stay as they are; no authorization.
 */
export abstract class ChaptersPublishedCount {
  abstract countPublished(): Promise<number>;
}
