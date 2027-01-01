// QZ-052: whether the author sees the whole quiz or one question, kept in this browser. A site that may not keep data
// starts with one question every time.
import { browserStorage } from '@mish/auth';

const KEY = 'mish.quizzes.editorWhole';

export function readWhole(): boolean {
  try {
    return browserStorage('localStorage')?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Where it cannot be stored (a full store) the choice holds for this visit. */
export function storeWhole(whole: boolean): void {
  try {
    browserStorage('localStorage')?.setItem(KEY, whole ? '1' : '0');
  } catch (error) {
    console.warn('the way of editing a quiz could not be stored', error);
  }
}
