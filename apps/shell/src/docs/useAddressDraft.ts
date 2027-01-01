import { useState } from 'react';

/**
 * The text of a field that is also kept in the address. The field shows its own copy: react-router renders navigations
 * in a transition, and a controlled input that gets its value from one loses the caret. `value` (from the address)
 * replaces the copy only when it is not an echo of what was committed: Back, Forward, a link to the page. An echo that
 * arrives late never overwrites newer typing.
 */
export function useAddressDraft(value: string, commit: (value: string) => void) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  // Texts committed that `value` has not shown yet, oldest first.
  const [sent, setSent] = useState<readonly string[]>([]);
  if (value !== seen) {
    setSeen(value);
    const echo = sent.indexOf(value);
    if (echo >= 0) setSent(sent.slice(echo + 1));
    else {
      setSent([]);
      setText(value);
    }
  }
  const change = (next: string) => {
    setText(next);
    setSent((all) => [...all, next]);
    commit(next);
  };
  return [text, change] as const;
}
