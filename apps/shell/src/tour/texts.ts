import type { TFunction } from '@mish/i18n';
import type { TourStepId } from './definitions';

/** The title and text of every step: one literal `shell:` key per text, so check:i18n sees each one. */
export function stepTexts(t: TFunction<'shell'>): Record<TourStepId, { title: string; body: string }> {
  return {
    welcome: { title: t('shell:tour.steps.welcome.title'), body: t('shell:tour.steps.welcome.body') },
    nav: { title: t('shell:tour.steps.nav.title'), body: t('shell:tour.steps.nav.body') },
    account: { title: t('shell:tour.steps.account.title'), body: t('shell:tour.steps.account.body') },
    models: { title: t('shell:tour.steps.models.title'), body: t('shell:tour.steps.models.body') },
    search: { title: t('shell:tour.steps.search.title'), body: t('shell:tour.steps.search.body') },
    chapters: { title: t('shell:tour.steps.chapters.title'), body: t('shell:tour.steps.chapters.body') },
    quizzes: { title: t('shell:tour.steps.quizzes.title'), body: t('shell:tour.steps.quizzes.body') },
    groups: { title: t('shell:tour.steps.groups.title'), body: t('shell:tour.steps.groups.body') },
    courses: { title: t('shell:tour.steps.courses.title'), body: t('shell:tour.steps.courses.body') },
    sharing: { title: t('shell:tour.steps.sharing.title'), body: t('shell:tour.steps.sharing.body') },
    myCourses: { title: t('shell:tour.steps.myCourses.title'), body: t('shell:tour.steps.myCourses.body') },
    reading: { title: t('shell:tour.steps.reading.title'), body: t('shell:tour.steps.reading.body') },
    model3d: { title: t('shell:tour.steps.model3d.title'), body: t('shell:tour.steps.model3d.body') },
    quizStart: { title: t('shell:tour.steps.quizStart.title'), body: t('shell:tour.steps.quizStart.body') },
    myResults: { title: t('shell:tour.steps.myResults.title'), body: t('shell:tour.steps.myResults.body') },
    adminContent: { title: t('shell:tour.steps.adminContent.title'), body: t('shell:tour.steps.adminContent.body') },
    adminGroups: { title: t('shell:tour.steps.adminGroups.title'), body: t('shell:tour.steps.adminGroups.body') },
  };
}
