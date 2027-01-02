import type { TFunction } from '@mish/i18n';
import type { TourStepId } from './definitions';

/** A phone or a tablet with nothing but its screen (as the viewer's NO_KEYBOARD): the tour speaks of touch there. */
export const isTouchOnly = () => window.matchMedia?.('(hover: none) and (pointer: coarse)').matches ?? false;

/** The title and text of every step: one literal `tour:` key per text, so check:i18n sees each one. */
export function stepTexts(t: TFunction<'tour'>, touch: boolean): Record<TourStepId, { title: string; body: string }> {
  return {
    welcome: {
      title: t('tour:steps.welcome.title'),
      body: touch ? t('tour:steps.welcome.bodyTouch') : t('tour:steps.welcome.body'),
    },
    nav: { title: t('tour:steps.nav.title'), body: t('tour:steps.nav.body') },
    account: { title: t('tour:steps.account.title'), body: t('tour:steps.account.body') },
    models: { title: t('tour:steps.models.title'), body: t('tour:steps.models.body') },
    search: { title: t('tour:steps.search.title'), body: t('tour:steps.search.body') },
    chapters: { title: t('tour:steps.chapters.title'), body: t('tour:steps.chapters.body') },
    quizzes: { title: t('tour:steps.quizzes.title'), body: t('tour:steps.quizzes.body') },
    groups: { title: t('tour:steps.groups.title'), body: t('tour:steps.groups.body') },
    courses: { title: t('tour:steps.courses.title'), body: t('tour:steps.courses.body') },
    sharing: { title: t('tour:steps.sharing.title'), body: t('tour:steps.sharing.body') },
    myCourses: { title: t('tour:steps.myCourses.title'), body: t('tour:steps.myCourses.body') },
    reading: { title: t('tour:steps.reading.title'), body: t('tour:steps.reading.body') },
    model3d: {
      title: t('tour:steps.model3d.title'),
      body: touch ? t('tour:steps.model3d.bodyTouch') : t('tour:steps.model3d.body'),
    },
    quizStart: { title: t('tour:steps.quizStart.title'), body: t('tour:steps.quizStart.body') },
    myResults: { title: t('tour:steps.myResults.title'), body: t('tour:steps.myResults.body') },
    adminTasks: { title: t('tour:steps.adminTasks.title'), body: t('tour:steps.adminTasks.body') },
    adminContent: { title: t('tour:steps.adminContent.title'), body: t('tour:steps.adminContent.body') },
    adminGroups: { title: t('tour:steps.adminGroups.title'), body: t('tour:steps.adminGroups.body') },
  };
}
