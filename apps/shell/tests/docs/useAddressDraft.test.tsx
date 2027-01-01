// @vitest-environment jsdom
// The search field of `/help` and its address (#1060): the field keeps its own text, the address follows it.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAddressDraft } from '../../src/docs/useAddressDraft';

afterEach(cleanup);

function draft(initial = '') {
  const commit = vi.fn();
  const view = renderHook(({ value }) => useAddressDraft(value, commit), { initialProps: { value: initial } });
  return {
    commit,
    text: () => view.result.current[0],
    type: (next: string) => act(() => view.result.current[1](next)),
    address: (value: string) => view.rerender({ value }),
  };
}

describe('the draft of a field kept in the address', () => {
  it('shows what is typed at once and commits it', () => {
    const field = draft('kód');
    expect(field.text()).toBe('kód');
    field.type('kódy');
    expect(field.text()).toBe('kódy');
    expect(field.commit).toHaveBeenLastCalledWith('kódy');
  });

  it('a late echo of an own write does not overwrite newer typing', () => {
    const field = draft();
    field.type('k');
    field.type('ko');
    field.type('kod');
    field.address('k');
    expect(field.text()).toBe('kod');
    field.address('kod');
    expect(field.text()).toBe('kod');
  });

  it('follows an address it did not write: Back, Forward, a link that clears it', () => {
    const field = draft();
    field.type('kód');
    field.address('kód');
    field.address('');
    expect(field.text()).toBe('');
    // Forward: the same text as once written is news again.
    field.address('kód');
    expect(field.text()).toBe('kód');
  });
});
