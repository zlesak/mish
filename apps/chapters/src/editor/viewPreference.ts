// CH-060: whether the author edits by subchapter, kept in this browser. A site that may not keep data starts with the
// whole chapter every time.
import { browserStorage } from '@mish/auth';

const KEY = 'mish.chapters.editorByPart';

export function readByPart(): boolean {
  try {
    return browserStorage('localStorage')?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** False where it could not be stored (a full store): the choice then holds for this visit. */
export function storeByPart(byPart: boolean): boolean {
  try {
    browserStorage('localStorage')?.setItem(KEY, byPart ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}
