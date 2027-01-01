import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the result of an attempt on a phone', () => {
  it('#727: a long name of the chapter wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    expect(css).toMatch(/\.params dd \{[^}]*overflow-wrap: break-word/);
  });

  it('ASM-071: a long name of the correct area wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    expect(css).toMatch(/\.answerLine dd \{[^}]*overflow-wrap: anywhere/);
  });
});

describe('the bar of an attempt, narrow (#613)', () => {
  it('wraps by the size of its text: with large text the numbers and the name have their own lines', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('/* Narrow, the bar wraps'));
    expect(narrow).toMatch(/\.barName \{[^}]*flex: 1 1 9rem;/);
    expect(narrow).toMatch(/\.barNumbers \{[^}]*flex: 1 1 10rem;/);
    expect(narrow).toMatch(/\.barNumbers:last-child \{[^}]*flex-basis: 100%;/);
  });
});

describe('the model of a result, narrow (#613)', () => {
  it('grows for the viewer’s own notes, which with large text would cover its buttons', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');
    expect(css).toMatch(/\[data-scene-slot\]:has\(\[data-viewer-state\] > p\) \{\s*block-size: auto;/);
  });
});

// e2e/specs/quiz-question-width.spec.ts measures it in a browser.
describe('the place of a question without a model (#983)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');

  it('on a computer it and Previous / Next are as wide as the header’s row', () => {
    expect(css).toMatch(
      /\.layout:not\(\[data-model\]\) \.main \{\s*max-inline-size: var\(--mish-size-content-max\);\s*padding-inline: var\(--quiz-inset\);/,
    );
    expect(css).toMatch(/\.layout:not\(\[data-model\]\) \.foot > \* \{[^}]*var\(--mish-size-content-max\)/);
  });

  it('narrow, a short one fills the window, so Previous / Next stand at its foot', () => {
    expect(css).toMatch(/\.layout:not\(\[data-model\]\) \{\s*min-block-size: calc\(100dvh - /);
  });
});

describe('a long option of a matching question (#983)', () => {
  it('does not widen the page: the column of the pairs may be narrower than its choice', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    expect(css).toMatch(/\.pairs \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  });
});

describe('a question on a model on a phone (#999)', () => {
  const player = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
  const columns = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');

  it('the bar of the attempt is one row that stays: numbers, time and saving; the name is only said', () => {
    expect(player).toMatch(/\.attemptName \{[^}]*clip-path: inset\(50%\);/);
    expect(columns).toMatch(
      /@media screen and \(width < 40rem\) and \(height >= 35rem\) \{\s*\.layout:has\(\[data-attempt\]\) \.bar \{\s*position: sticky;/,
    );
  });

  it('on its side the model stands beside the question, and nothing is stuck', () => {
    expect(columns).toContain('(width >= 40rem) and (height < 35rem) and (orientation: landscape)');
    // The bar sticks beside the question on a computer only.
    for (const block of columns.split('@media').slice(1))
      if (block.includes('(orientation: landscape)')) expect(block).not.toMatch(/\.bar \{\s*position: sticky;/);
  });

  it('the letters stay 44 px to the finger', () => {
    expect(player).toMatch(
      /\.letterOption \{[^}]*min-inline-size: var\(--mish-size-target-min\);\s*min-block-size: var\(--mish-size-target-min\);/,
    );
  });
});

describe('an attempt on a phone on its side (#999)', () => {
  const columns = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');

  it('the computer’s bar, with its insets, is from 64rem only: narrower it would make the page scroll sideways', () => {
    for (const block of columns.split('@media').slice(1))
      if (block.includes('--quiz-inset)'))
        expect(block.slice(0, block.indexOf('{')).trim()).toBe('screen and (width >= 64rem)');
  });
});

describe('the foot of a phone on its side (#999)', () => {
  const columns = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');

  it('the room under the text follows the height of the foot, not a number', () => {
    expect(columns).toContain('padding-block-end: calc(var(--quiz-foot, 0rem) + var(--mish-space-2));');
  });
});

describe('the phone foot, the cookie strip and the way to the summary (#999)', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/player', file), 'utf8');

  // The scenario "Na telefonu je otázka s modelem i listováním vidět bez rolování" runs with the strip shown.
  it('the foot stays above the cookie strip, so "Předchozí" and "Další" are in sight with it', () => {
    const css = read('AttemptColumns.module.css');
    expect(css).toMatch(/\.foot \{[^}]*position: sticky;[^}]*inset-block-end: var\(--mish-cookie-bar-height, 0\)/);
    expect(css).not.toMatch(/--mish-cookie-bar-height'\]/);
  });

  it('only the numbers scroll, the way to the summary stays in sight', () => {
    expect(read('Player.module.css')).toMatch(/\.numbersScroll \{[^}]*overflow-x: auto;/);
    const view = read('AttemptView.tsx');
    expect(view.indexOf('styles.summaryStep')).toBeGreaterThan(view.indexOf('</ol>'));
  });
});

describe('the scene of a question on a phone on its side (#999)', () => {
  it('grows with the notes under the model, they do not fall off its colour', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');
    const side = css.slice(css.indexOf('/* #999: a phone on its side'), css.indexOf('/* #999: a phone keeps the time'));
    const stage = /\n {2}\.stage \{[^}]*\}/.exec(side)![0];
    expect(stage).toMatch(/min-block-size: max\(15rem,/);
    expect(stage).not.toMatch(/\n {4}block-size:/);
  });
});
