// mishappfrontend#84: every video file the landing page refers to exists in the release (apps/shell/public).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { showcaseVideos, videoFiles, type ShowcaseVideo } from '../../src/landing/videos';

const publicDir = path.resolve(import.meta.dirname, '../../public');
const missing = (videos: readonly ShowcaseVideo[]) =>
  videoFiles(videos).filter((file) => !existsSync(path.join(publicDir, file)));

describe('landing videos', () => {
  it('every referenced video, poster and caption file exists in apps/shell/public', () => {
    expect(missing(showcaseVideos)).toEqual([]);
  });

  it('mutant: a video whose files were never committed is caught (all three files named)', () => {
    const ghost: ShowcaseVideo = {
      id: 'model',
      sources: [{ src: '/landing/modelgif.webm', type: 'video/webm' }],
      poster: '/landing/modelgif-poster.jpg',
      captions: '/landing/modelgif.vtt',
    };
    expect(missing([...showcaseVideos, ghost])).toEqual([
      '/landing/modelgif.webm',
      '/landing/modelgif-poster.jpg',
      '/landing/modelgif.vtt',
    ]);
  });

  it('a file that exists passes (the check looks at the real public folder)', () => {
    const real: ShowcaseVideo = { id: 'x', sources: [{ src: '/page-init.js', type: 'video/webm' }] };
    expect(missing([real])).toEqual([]);
  });
});
