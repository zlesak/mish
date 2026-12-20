import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScrollRegion } from '../../../src/patterns/ScrollRegion/ScrollRegion';

// #320: a table wider than the screen (320 px) scrolls inside its own box; a keyboard user must be able to reach that
// box to scroll it (WCAG 2.1.1, axe `scrollable-region-focusable`), and a screen reader must hear what it is.

function Table({ labelled }: { labelled?: boolean }) {
  return labelled ? (
    <ScrollRegion aria-labelledby="cap">
      <table>
        <caption id="cap">Dosah podkapitol</caption>
        <tbody>
          <tr>
            <td>1</td>
          </tr>
        </tbody>
      </table>
    </ScrollRegion>
  ) : (
    <ScrollRegion aria-label="Tabulka">
      <table>
        <tbody>
          <tr>
            <td>1</td>
          </tr>
        </tbody>
      </table>
    </ScrollRegion>
  );
}

describe('#320 ScrollRegion', () => {
  it('is a region named by the caption it wraps, and Tab reaches it', async () => {
    render(
      <>
        <button type="button">Před</button>
        <Table labelled />
      </>,
    );
    const region = screen.getByRole('region', { name: 'Dosah podkapitol' });
    expect(region.querySelector('table')).not.toBeNull();
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Před' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(region);
  });

  it('takes a plain aria-label too', () => {
    render(<Table />);
    expect(screen.getByRole('region', { name: 'Tabulka' }).tabIndex).toBe(0);
  });

  it('the host’s class and props reach the box, but not a tabIndex or role that would break it', () => {
    render(
      // @ts-expect-error -- role and tabIndex are the component's, not the host's
      <ScrollRegion aria-label="X" className="host" data-x="1" role="group" tabIndex={-1}>
        <p>a</p>
      </ScrollRegion>,
    );
    const region = screen.getByRole('region', { name: 'X' });
    expect(region.className).toMatch(/host/);
    expect(region.dataset['x']).toBe('1');
    expect(region.tabIndex).toBe(0);
  });

  it('scrolls sideways inside itself and draws the focus ring from the tokens', () => {
    const css = readFileSync(
      path.join(import.meta.dirname, '../../../src/patterns/ScrollRegion/ScrollRegion.module.css'),
      'utf8',
    );
    expect(css).toMatch(/overflow-x:\s*auto/);
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*var\(--mish-focus-width\) solid var\(--mish-color-focus\)/);
  });
});
