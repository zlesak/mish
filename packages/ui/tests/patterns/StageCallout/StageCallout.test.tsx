import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { StageCallout } from '../../../src/patterns/StageCallout/StageCallout';

// #302: the callout shared by the landing page's stage and the viewer's area callouts.

describe('#302 StageCallout', () => {
  it('is a point, a line and a chip in a root of no size; shown only when told so (the stage hides turned-away points)', () => {
    const { container, rerender } = render(<StageCallout text="Hlavice" side="right" lift="up" />);
    const root = container.firstElementChild as HTMLElement;
    expect([...root.children].map((c) => c.tagName)).toEqual(['SPAN', 'SPAN', 'SPAN']);
    expect(root.lastElementChild!.textContent).toBe('Hlavice');
    expect(root.dataset['visible']).toBe('false');
    rerender(<StageCallout text="Hlavice" side="right" lift="up" visible />);
    expect(root.dataset['visible']).toBe('true');
  });

  it('#454: `line={false}` leaves the vertical line out (point and chip only); the default keeps it', () => {
    const { container, rerender } = render(<StageCallout text="A" side="right" lift="down" line={false} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.children).toHaveLength(2);
    expect(root.lastElementChild!.textContent).toBe('A');
    rerender(<StageCallout text="A" side="right" lift="down" />);
    expect(root.children).toHaveLength(3);
  });

  it('puts no inline style in the markup unless the host asks (the pre-rendered landing page has a CSP)', () => {
    const { container } = render(<StageCallout text="A" side="left" lift="down" visible />);
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('side and lift choose the classes; the host’s class, style, selection and chip props reach the right elements', () => {
    const { container } = render(
      <StageCallout
        text="A"
        side="left"
        lift="down"
        className="host"
        selected
        interactive
        data-area-key="k"
        chipStyle={{ maxInlineSize: '40px' }}
        style={{ transform: 'translate(1px, 2px)' }}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toMatch(/left/);
    expect(root.className).toMatch(/down/);
    expect(root.className).toContain('host');
    expect(root.className).not.toMatch(/\bright\b|\bup\b/);
    expect(root.dataset['selected']).toBe('true');
    expect(root.dataset['areaKey']).toBe('k');
    expect(root.style.transform).toBe('translate(1px, 2px)');
    const chip = root.lastElementChild as HTMLElement;
    expect(chip.style.maxInlineSize).toBe('40px');
    expect(chip.dataset['interactive']).toBe('true');
  });

  it('a chip is not interactive by default: the stage’s take no pointer events', () => {
    const { container } = render(<StageCallout text="A" side="right" lift="up" />);
    expect((container.firstElementChild!.lastElementChild as HTMLElement).dataset['interactive']).toBeUndefined();
  });

  it('light and dark: only tokens (white on the stage navy, AA by the token pairs), the area’s colour only as a variable', () => {
    const css = readFileSync(
      path.join(import.meta.dirname, '../../../src/patterns/StageCallout/StageCallout.module.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    expect(css).toContain('background: var(--callout-dot, var(--mish-color-stage-accent))');
    expect(css).toContain('--callout-halo');
  });
});
