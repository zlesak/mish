// Accessibility checks for component tests (#386): axe-core in jsdom and the ARIA id references that must resolve.
import axe from 'axe-core';

/** Rules that need a real layout engine (jsdom computes no colours or boxes); the e2e and Storybook runs cover them. */
const NEEDS_LAYOUT = ['color-contrast', 'color-contrast-enhanced', 'target-size'];
/** Page-level rules: a lone component is not a page. */
const PAGE_RULES = ['landmark-one-main', 'page-has-heading-one', 'region'];

/** axe violations under `root` (the whole body by default: the live announcer and portals live there), as "id: target" lines for a readable failure. */
export async function axeViolations(root: Element = document.body): Promise<string[]> {
  const { violations } = await axe.run(root, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    rules: Object.fromEntries([...NEEDS_LAYOUT, ...PAGE_RULES].map((id) => [id, { enabled: false }])),
  });
  return violations.flatMap((v) => v.nodes.map((n) => `${v.impact} ${v.id}: ${n.html}`));
}

const REFERENCES = ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-errormessage'];

/** `aria-labelledby` and the like under `root` that name an id no element in the document has. */
export function danglingReferences(root: Element | Document = document): string[] {
  const problems: string[] = [];
  for (const attribute of REFERENCES) {
    for (const el of root.querySelectorAll(`[${attribute}]`)) {
      for (const id of (el.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)) {
        if (!document.getElementById(id)) problems.push(`${attribute}="${id}" on ${el.outerHTML.slice(0, 120)}`);
      }
    }
  }
  return problems;
}
