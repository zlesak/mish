import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, within } from 'storybook/test';
import hidden from '../../internal/a11y.module.css';
import { ScrollRegion } from './ScrollRegion';

// #320: a table wider than the screen scrolls in its own box, which the keyboard reaches. The test-runner's axe run
// (light, dark, 320 px) checks `scrollable-region-focusable` and that the page itself does not scroll sideways.
const caption = 'Dosah podkapitol: kolik studentů je otevřelo a dočetlo a medián doby čtení';
const columns = ['Podkapitola', 'Otevřelo', 'Dočetlo', 'Medián doby čtení', 'Poznámka'];
const hiddenColumn = 'Podrobnosti';
const rows = [
  ['Úvod do kostry dolní končetiny', '7 z 12', '6 z 12', '1 min 35 s', 'bez poznámky'],
  ['Kost stehenní a její spojení', '5 z 12', '4 z 12', '2 min 10 s', 'bez poznámky'],
];

function WideTable({ hiddenHeader = false }: { hiddenHeader?: boolean }) {
  return (
    <ScrollRegion aria-labelledby="scroll-region-caption">
      <table style={{ borderCollapse: 'collapse', whiteSpace: 'nowrap' }}>
        <caption id="scroll-region-caption" style={{ textAlign: 'start' }}>
          {caption}
        </caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c}
                scope="col"
                style={{ padding: 'var(--mish-space-2) var(--mish-space-3)', textAlign: 'start' }}
              >
                {c}
              </th>
            ))}
            {hiddenHeader ? (
              <th scope="col">
                <span className={hidden.visuallyHidden}>{hiddenColumn}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(([head, ...cells]) => (
            <tr key={head}>
              <th scope="row" style={{ padding: 'var(--mish-space-2) var(--mish-space-3)', textAlign: 'start' }}>
                {head}
              </th>
              {cells.map((c, i) => (
                <td key={columns[i + 1]} style={{ padding: 'var(--mish-space-2) var(--mish-space-3)' }}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

const meta = {
  title: 'Patterns/ScrollRegion',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A phone: the table is wider than the screen and scrolls inside its box, not the page. */
export const Narrow320: Story = {
  tags: ['viewport-320'],
  render: () => <WideTable />,
};

/**
 * The keyboard reaches the box (Tab), it is a region named by the caption, and it does overflow, so the arrow keys have
 * something to scroll. Not in the visual tests: the focus ring appears only once the play function ran.
 */
export const KeyboardReach: Story = {
  tags: ['skip-visual'],
  render: () => (
    <div style={{ inlineSize: '16rem' }}>
      <WideTable />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const region = within(canvasElement).getByRole('region', { name: caption });
    await userEvent.tab();
    await expect(region).toHaveFocus();
    // the focus ring is visible: the token ring (solid, --mish-focus-width), not the browser's default auto outline
    await expect(getComputedStyle(region).outlineStyle).toBe('solid');
    await expect(getComputedStyle(region).outlineWidth).not.toBe('0px');
    await expect(region.scrollWidth).toBeGreaterThan(region.clientWidth);
  },
};

/** A column header for screen readers only, at the far end of a wide table: it stays in the box, the page stays put. */
export const HiddenHeader320: Story = {
  tags: ['viewport-320', 'skip-visual'],
  render: () => <WideTable hiddenHeader />,
  play: async () => {
    const page = document.documentElement;
    await expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth);
  },
};
