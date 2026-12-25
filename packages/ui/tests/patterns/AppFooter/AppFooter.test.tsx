import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AppFooter, type AppFooterProps } from '../../../src/patterns/AppFooter/AppFooter';

const props: AppFooterProps = {
  navigationLabel: 'Povinné informace',
  operator: 'Provozovatel',
  contact: { label: 'Kontakt', href: 'mailto:x@example.invalid' },
  links: {
    accessibility: { label: 'Přístupnost', href: '/a' },
    privacy: { label: 'Osobní údaje', href: '/b' },
    cookies: { label: 'Cookies', href: '/c' },
    licences: { label: 'Licence', href: '/d' },
  },
};

describe('AppFooter "Nahoru" link (#288)', () => {
  it('gives way to the floating button on a wide screen, except where the content says there is none (#613)', () => {
    const css = readFileSync(
      path.join(import.meta.dirname, '../../../src/patterns/AppFooter/AppFooter.module.css'),
      'utf8',
    );
    const wide = css.slice(css.indexOf('@media (width >= 84.5rem)'));
    expect(wide).toContain(':global(:not(:has([data-footer-top]))) > .footer .toTop {\n    display: none;');
  });

  it('is absent unless asked for', () => {
    render(<AppFooter {...props} />);
    expect(screen.queryByRole('link', { name: 'Nahoru' })).toBeNull();
  });

  it('links to the main content and runs the handler instead of jumping', () => {
    const onClick = vi.fn();
    render(<AppFooter {...props} toTop={{ label: 'Nahoru', onClick }} />);
    const link = screen.getByRole('link', { name: 'Nahoru' });
    expect(link.getAttribute('href')).toBe('#main-content');
    expect(fireEvent.click(link)).toBe(false); // default prevented
    expect(onClick).toHaveBeenCalledOnce();
  });
});
