// #286 (MOD-024): area callouts name the areas, in a quiz that is the answer. The viewer refuses them in every quiz mode
// by itself (mode 'quiz', highlightOn 'shown'; ModelViewer.callouts.test.tsx), and on top of that no quiz host may
// ask for them: neither the question editor's nor the player's texture scene, nor anything else of this app.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  (file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file),
);

describe('quiz hosts never pass area callouts', () => {
  it('no source file of @mish/quizzes mentions areaCallouts', () => {
    expect(sources.length).toBeGreaterThan(10);
    const offenders = sources.filter((file) => /areaCallouts/.test(readFileSync(path.join(src, file), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('both texture scenes still use the viewer in a quiz mode (the guard looks at the right files)', () => {
    for (const file of ['editor/TextureScene.tsx', 'player/TextureScene.tsx']) {
      const text = readFileSync(path.join(src, file), 'utf8');
      expect(text, file).toMatch(/<ModelViewer\b/);
    }
    expect(readFileSync(path.join(src, 'player/TextureScene.tsx'), 'utf8')).toMatch(/\bmode="quiz"/);
  });
});
