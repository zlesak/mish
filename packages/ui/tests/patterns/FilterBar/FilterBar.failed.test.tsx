// #425: a listing whose request failed has nothing to count. The bar's live region then stays empty (the listing's error
// notification is what a screen reader hears), instead of "Počítám…" next to the error; the region itself stays in the
// page, so the count is announced again once a retry succeeds.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FilterBar } from '../../../src/patterns/FilterBar/FilterBar';

afterEach(cleanup);

const bar = (resultCount: string, failed?: boolean) => (
  <FilterBar
    label="Filtry modelů"
    search={{ label: 'Hledat', value: '', onChange: () => {} }}
    resultCount={resultCount}
    {...(failed === undefined ? {} : { failed })}
  />
);

describe('FilterBar with a failed listing (#425)', () => {
  it('says nothing in the count while failed, and the count again after a retry, in the same live region', () => {
    const { rerender } = render(bar('Počítám kapitoly…', true));
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    expect(screen.queryByText('Počítám kapitoly…')).toBeNull();
    rerender(bar('Nalezeno 9 kapitol', false));
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('Nalezeno 9 kapitol');
  });

  it('without failed the count is said as given', () => {
    render(bar('Počítám kapitoly…'));
    expect(screen.getByRole('status').textContent).toBe('Počítám kapitoly…');
  });
});
