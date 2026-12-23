// What a signed-in user's account offers (NAV-006, #61, #456): one list and one way to run it, for the header's menu
// and for the phone's sheet (#655).
import type { TFunction } from '@mish/i18n';
import { requestSignOut } from '../auth/signOut';
import { paths } from '../paths';
import { remotes } from '../remotes';
import { startTour } from '../tour/state';

export interface AccountItem {
  id: 'profile' | 'my-results' | 'tour' | 'sign-out';
  label: string;
  /** A page; without it the item is an action (runAccountAction). */
  href?: string;
}

export function accountItems(t: TFunction<'shell'>): AccountItem[] {
  return [
    { id: 'profile', label: t('shell:account.profile'), href: paths.profile },
    // #61: the student's (and the teacher's own) attempts; the route belongs to the quizzes remote.
    { id: 'my-results', label: t('shell:account.myResults'), href: `${remotes.quizzes.basePath}/results` },
    // #456: the guided tour again, whenever the user wants it (never only once, after the first sign-in).
    { id: 'tour', label: t('shell:account.tour') },
    { id: 'sign-out', label: t('shell:account.signOut') },
  ];
}

export function runAccountAction(id: string, t: TFunction<'shell'>): void {
  if (id === 'sign-out') requestSignOut(t);
  if (id === 'tour') startTour();
}
