import { useId, useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { foldSearch as fold } from './foldSearch';
import { showOption } from './showOption';

/**
 * Shows the option the keyboard is on: in its list, then in a window lower than the stage, where the page moves only as
 * far as the option needs (and stays clear of what the page pins to its edges, by its scroll-padding).
 */
function reveal(optionId: string): void {
  const option = document.getElementById(optionId);
  const list = option?.closest('[role="listbox"]');
  if (!option || !list) return;
  showOption(list, option);
  option.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Search and keyboard of the list of areas (#243, #668): one Tab stop, the text box. Typing filters without case and
 * diacritics, ↓/↑ move the active option (`aria-activedescendant`), Enter chooses, Escape empties the search – and only
 * with nothing to empty goes on to whoever holds the list (the panel closes).
 */
export function useAreaListKeys<T>(all: readonly T[], name: (option: T) => string, choose: (option: T) => void) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  // Another set of areas (another texture or model) starts with an empty search.
  const set = all.map(name).join('\n');
  const [searched, setSearched] = useState(set);
  if (searched !== set) {
    setSearched(set);
    setQuery('');
    setActive(-1);
  }
  const options = query ? all.filter((option) => fold(name(option)).includes(fold(query))) : all;
  const current = active >= 0 && active < options.length ? active : -1;
  const optionId = (index: number) => `${id}-option-${index}`;

  const move = (index: number) => {
    setActive(index);
    reveal(optionId(index));
  };
  // Typing goes to the first match, which is in the page only now.
  useLayoutEffect(() => {
    if (query) reveal(`${id}-option-0`);
  }, [id, query]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      if (current < 0) move(down ? 0 : options.length - 1);
      else move(down ? Math.min(options.length - 1, current + 1) : Math.max(0, current - 1));
    } else if (event.key === 'Enter') {
      const option = current >= 0 ? options[current] : undefined;
      if (option === undefined) return;
      event.preventDefault();
      setActive(-1);
      choose(option);
    } else if (event.key === 'Escape' && query) {
      event.preventDefault();
      setQuery('');
      setActive(-1);
    }
  };

  // Back in the search by Tab: the browser shows the text box, not the option left active.
  const onKeyUp = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab' && current >= 0) reveal(optionId(current));
  };

  return {
    id,
    query,
    options,
    current,
    optionId,
    onKeyDown,
    onKeyUp,
    search: (text: string) => {
      setQuery(text);
      setActive(text ? 0 : -1);
    },
  };
}
