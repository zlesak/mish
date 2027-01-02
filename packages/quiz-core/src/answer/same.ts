// Is it the same answer, written differently? The server (which answers of a submission the result does not hold) and the
// player (which of its own a closed attempt does not hold) tell a student that an answer was lost only when it was. The
// order of ticked options says nothing; nor do, in an open answer, the spaces around it and what cannot be seen. Its case
// does: a question may score by it (`exactMatch`), which nobody is told here. Nothing chosen or written is the same as no
// answer. Browser-safe: it knows nothing of the key.
import { foldAnswer } from '../normalize/index.js';
import type { Answer } from '../types/index.js';
import { isEmptyAnswer } from './empty.js';

/** What an answer says, as one text. */
function meaning(answer: Answer): string {
  switch (answer.type) {
    case 'SINGLE_CHOICE':
      return answer.itemId;
    case 'MULTIPLE_CHOICE':
      return JSON.stringify([...answer.itemIds].sort());
    case 'ORDERING':
      return JSON.stringify(answer.order);
    case 'MATCHING':
      return JSON.stringify(Object.entries(answer.matches).sort(([a], [b]) => (a < b ? -1 : 1)));
    case 'TEXTURE_CLICK':
      return answer.letter;
    case 'OPEN_TEXT':
      return foldAnswer(answer.text, true);
  }
}

export function sameAnswer(a: Answer | null | undefined, b: Answer | null | undefined): boolean {
  const none = (x: Answer | null | undefined): x is null | undefined => !x || isEmptyAnswer(x);
  if (none(a) || none(b)) return none(a) && none(b);
  return a.type === b.type && meaning(a) === meaning(b);
}
