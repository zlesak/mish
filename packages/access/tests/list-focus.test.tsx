// @vitest-environment jsdom
// Where the keyboard goes when a row of a list is removed (#437): never to <body>.
import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useListFocus, type Removed } from '../src/list-focus';

const idOf = (row: string) => row;
const buttonId = (id: string) => `remove-${id}`;
afterEach(cleanup);

let set: (rows: string[] | undefined, failed?: boolean) => void;
let mark: (removed: Removed | null) => void;
function List({ off }: { off?: string }) {
  const [state, setState] = useState<{ rows: string[] | undefined; failed: boolean }>({
    rows: ['a', 'b', 'c'],
    failed: false,
  });
  const markRemoved = useListFocus(state.rows, { idOf, buttonId, fallbackId: 'add', failed: state.failed });
  useEffect(() => {
    set = (rows, failed = false) => setState({ rows, failed });
    mark = markRemoved;
  });
  return (
    <>
      {state.rows?.map((row) => (
        <button key={row} id={buttonId(row)} disabled={row === off}>
          {row}
        </button>
      ))}
      <button id="add">add</button>
    </>
  );
}
const focused = () => (document.activeElement === document.body ? '' : document.activeElement?.textContent);
const remove = (removed: Removed, rows: string[] | undefined, failed = false) =>
  act(() => {
    mark(removed);
    set(rows, failed);
  });

describe('useListFocus', () => {
  it('the row now in its place', () => {
    render(<List />);
    remove({ at: 1 }, ['a', 'c']);
    expect(focused()).toBe('c');
  });

  it('the one above, when the last row was removed', () => {
    render(<List />);
    remove({ at: 2, id: 'c' }, ['a', 'b']);
    expect(focused()).toBe('b');
  });

  it('the add button, when no row is left', () => {
    render(<List />);
    remove({ at: 0, id: 'a' }, []);
    expect(focused()).toBe('add');
  });

  it('the add button, when the neighbour cannot be pressed', () => {
    render(<List off="a" />);
    remove({ at: 0 }, ['a']);
    expect(focused()).toBe('add');
  });

  it('waits until the named row has gone', () => {
    render(<List />);
    remove({ at: 0, id: 'a' }, ['a', 'b']);
    expect(focused()).toBe('');
    act(() => set(['b']));
    expect(focused()).toBe('b');
  });

  it('a list that cannot be read: the add button, and nothing is left for later', () => {
    render(<List />);
    remove({ at: 0, id: 'a' }, undefined, true);
    expect(focused()).toBe('add');
    screen.getByRole('button', { name: 'add' }).blur();
    act(() => set(['b']));
    expect(focused()).toBe('');
  });

  it('a mark taken back moves nothing', () => {
    render(<List />);
    act(() => mark({ at: 0 }));
    act(() => {
      mark(null);
      set(['b']);
    });
    expect(focused()).toBe('');
  });
});
