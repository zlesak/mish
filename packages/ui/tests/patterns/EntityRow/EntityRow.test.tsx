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

  it('#666: takes an h3 in a list that stands under a heading of its own', () => {
    render(<EntityRow titleLevel={3} title="Femur" meta={[]} />);
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Femur');
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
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

  it('takes an action of the item after its text, outside the heading', () => {
    render(<EntityRow title="Femur" meta={[]} action={<a href="#edit">Upravit</a>} />);
    const row = screen.getByRole('listitem');
    expect(row.lastElementChild!.textContent).toBe('Upravit');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Femur');
  });

  it('shows details without labels as a plain list, not as terms and definitions', () => {
    render(<EntityRow title="Femur" meta={[{ value: '2 kapitoly' }, null, { value: 'Vlastníte' }]} />);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Femur2 kapitolyVlastníte',
      '2 kapitoly',
      'Vlastníte',
    ]);
    expect(screen.queryByRole('term')).toBeNull();
  });

  it('can keep the description to two lines', () => {
    render(<EntityRow title="Femur" meta={[]} description="Stehenní kost" clampDescription />);
    expect(screen.getByText('Stehenní kost').hasAttribute('data-clamp')).toBe(true);
  });

  it('names the list when asked to', () => {
    render(
      <EntityList aria-label="Kurzy">
        <EntityRow title="Femur" meta={[]} />
      </EntityList>,
    );
    expect(screen.getByRole('list', { name: 'Kurzy' })).toBeTruthy();
  });
});
