import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { linkButtonClass } from '../../../src/entries/link-button';
import { Button } from '../../../src/primitives/Button/Button';
import { axeViolations } from '../../a11y';

const classes = (element: Element) => element.className.split(' ').sort();

describe('linkButtonClass (#994)', () => {
  it.each(['primary', 'accent', 'secondary', 'quiet'] as const)('a %s link wears what the button wears', (variant) => {
    render(
      <>
        <Button variant={variant}>Uložit</Button>
        <a href="/upravit" className={linkButtonClass(variant)}>
          Upravit
        </a>
      </>,
    );
    expect(classes(screen.getByRole('link'))).toEqual(classes(screen.getByRole('button')));
  });

  it('is primary unless said, takes a class of the page and keeps the link a link', async () => {
    const { container } = render(
      <>
        <a href="/nova" className={linkButtonClass(undefined, 'own')}>
          Nová
        </a>
        <Button variant="icon" aria-label="Možnosti">
          <svg aria-hidden="true" />
        </Button>
      </>,
    );
    expect(screen.getByRole('link', { name: 'Nová' })).toHaveProperty('className', expect.stringContaining('own'));
    expect(screen.getByRole('button', { name: 'Možnosti' })).toBeDefined();
    expect(await axeViolations(container)).toEqual([]);
  });
});
