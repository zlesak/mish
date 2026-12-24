// @vitest-environment jsdom
// #659: the one row of the listings of models, chapters and quizzes.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EntityList, EntityRow } from '../../../src/entries/entity-row';

afterEach(cleanup);

describe('EntityRow (#659)', () => {
  it('is a list item with an h2 of the name alone; badges, description and meta follow it', () => {
    render(
      <EntityList busy data-tour="chapters-list">
        <EntityRow
          title={<a href="#femur">Femur</a>}
          badges={[<span key="state">Koncept</span>, null]}
          description="Stehenní kost"
          meta={[{ label: 'Modely', value: 2 }, null, { label: 'Autor', value: 'alice' }]}
        />
      </EntityList>,
    );
    const list = screen.getByRole('list');
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(list.getAttribute('data-tour')).toBe('chapters-list');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Femur');
    expect(screen.getByRole('listitem').textContent).toBe('FemurKonceptStehenní kostModely2Autoralice');
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['Modely', 'Autor']);
    expect(screen.getAllByRole('definition').map((value) => value.textContent)).toEqual(['2', 'alice']);
  });

  it('keeps no place for a picture it has not got', () => {
    render(<EntityRow title="Femur" meta={[]} />);
    const row = screen.getByRole('listitem');
    expect(row.children).toHaveLength(1);
    expect(row.querySelector('p')).toBeNull();
  });

  it('has no box for badges when none of them applies', () => {
    render(<EntityRow title="Femur" meta={[]} badges={[null, null]} />);
    expect(screen.getByRole('heading', { level: 2 }).parentElement!.children).toHaveLength(1);
  });

  it('puts the picture before the text', () => {
    render(<EntityRow title="Femur" meta={[]} picture={<img src="femur.png" alt="" />} />);
    const row = screen.getByRole('listitem');
    expect(row.children).toHaveLength(2);
    expect(row.firstElementChild?.querySelector('img')).not.toBeNull();
  });
});
