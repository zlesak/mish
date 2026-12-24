// Is an answer empty (#250, ASM-023, ASM-052)? The single definition the player (question state, navigation, summary)
// and the server (grading, answeredCount) share: an answer the student cleared counts as not answered. Empty = no
// ticked option, an open answer of whitespace and invisible characters only, an ordering without any item, a matching
// without any pair. A partial ordering or matching is not empty (it is answered and incorrect, ASM-026, ASM-032). A
// single choice and a texture click always carry a choice. Browser-safe: it knows nothing of the key.
import { withoutInvisible } from '../shared/text.js';
import type { Answer } from '../types/index.js';

export function isEmptyAnswer(answer: Answer): boolean {
  switch (answer.type) {
    case 'MULTIPLE_CHOICE':
      return answer.itemIds.length === 0;
    case 'OPEN_TEXT':
      return withoutInvisible(answer.text).trim() === '';
    case 'ORDERING':
      return answer.order.length === 0;
    case 'MATCHING':
      return Object.keys(answer.matches).length === 0;
    case 'SINGLE_CHOICE':
    case 'TEXTURE_CLICK':
      return false;
  }
}
