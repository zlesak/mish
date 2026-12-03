/**
 * Showcase videos of the landing page (#116). A video is shown only when its files are in the release: the old system
 * linked videos that were never committed and showed empty players (mishappfrontend#84), so videos.test.ts checks
 * that every file listed here exists in apps/shell/public. M1 has none (main's decision, W13): they come with approved
 * texts and captions (or a text description for a silent clip, WCAG 1.2.1).
 */
export interface ShowcaseVideo {
  /** Key of the caption text in the `shell` catalog (the video's accessible description). */
  readonly id: string;
  /** Files under apps/shell/public, absolute from the site root: `/landing/<name>.webm`. */
  readonly sources: readonly { readonly src: `/${string}`; readonly type: 'video/webm' | 'video/mp4' }[];
  readonly poster?: `/${string}`;
  /** WebVTT captions, required when the video has sound. */
  readonly captions?: `/${string}`;
}

/** The loop of the hero (`hero`: the viewer turning a specimen) and one loop per study step of the landing page: `id` is `step1` (chapter), `step2` (model viewer) or `step3` (quiz). */
export const showcaseVideos: readonly ShowcaseVideo[] = [];

/** Every file a showcase video refers to. */
export const videoFiles = (videos: readonly ShowcaseVideo[]): string[] =>
  videos.flatMap((video) => [
    ...video.sources.map((source) => source.src),
    ...(video.poster ? [video.poster] : []),
    ...(video.captions ? [video.captions] : []),
  ]);
