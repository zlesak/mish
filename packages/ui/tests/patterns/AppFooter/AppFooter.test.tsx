import { fireEvent, render, screen } from '@testing-library/react';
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
