// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// #999: the selector of the one-line row, tried on the markup of a reader (ReaderColumns), not only read as text.
/** As one line, however the formatter breaks the long selector. */
const css = fs
  .readFileSync(path.join(process.cwd(), 'src/react/SpecimenPanel.module.css'), 'utf8')
  .replace(/\s+/g, ' ')
  .replace(/:global\( /g, ':global(')
  .replace(/ \) \./g, ') .');
const found = /:global\(([^{}]*)\) \.rowText \{/.exec(css)![1]!;
const selector = `${found} .rowText`;

const reader = ({ compact = true, panel = false, tip = false } = {}) => {
  document.body.innerHTML = `
    <div ${compact ? 'data-compact' : ''}>
      <section>
        <div><button aria-expanded="true">Sbalit model</button></div>
        <div data-viewer-fill="">
          <div data-toggletip=""><button aria-expanded="${tip}">?</button></div>
          <button aria-expanded="${panel}">Oblasti modelu</button>
          <p class="rowText">Vybraná oblast: Krček</p>
        </div>
      </section>
    </div>`;
  return document.querySelector('.rowText')!;
};

afterEach(() => void (document.body.innerHTML = ''));

describe('the row of the selection in the small scene', () => {
  it('is one line, though "Sbalit model" above it is expanded', () => {
    expect(reader().matches(selector)).toBe(true);
    expect(reader({ tip: true }).matches(selector)).toBe(true);
  });

  it('is whole in a whole scene and with a panel of the viewer opened', () => {
    expect(reader({ compact: false }).matches(selector)).toBe(false);
    expect(reader({ panel: true }).matches(selector)).toBe(false);
  });
});
