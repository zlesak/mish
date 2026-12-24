import { useId, useState, type KeyboardEvent } from 'react';
import { foldSearch as fold } from './foldSearch';
import { showOption } from './showOption';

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
    const option = document.getElementById(optionId(index));
    const list = option?.closest('[role="listbox"]');
    if (option && list) showOption(list, option);
  };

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

  return {
    id,
    query,
    options,
    current,
    optionId,
    onKeyDown,
    search: (text: string) => {
      setQuery(text);
      setActive(text ? 0 : -1);
    },
  };
}
