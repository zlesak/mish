// The cs text catalogs the tests compare the screens with (@mish/i18n). Separate from release.ts, which reads the
// assembled release: steps and specs that only need texts load without a release on disk (bddgen, CI step order).
import shellCs from '../../packages/i18n/locales/cs/shell.json' with { type: 'json' };
import landingCs from '../../packages/i18n/locales/cs/landing.json' with { type: 'json' };
import infoCs from '../../packages/i18n/locales/cs/info.json' with { type: 'json' };
import profileCs from '../../packages/i18n/locales/cs/profile.json' with { type: 'json' };
import studyCs from '../../packages/i18n/locales/cs/study.json' with { type: 'json' };
import tourCs from '../../packages/i18n/locales/cs/tour.json' with { type: 'json' };
import modelsCs from '../../packages/i18n/locales/cs/models.json' with { type: 'json' };
import chaptersCs from '../../packages/i18n/locales/cs/chapters.json' with { type: 'json' };
import quizzesCs from '../../packages/i18n/locales/cs/quizzes.json' with { type: 'json' };
import quizEditorCs from '../../packages/i18n/locales/cs/quiz-editor.json' with { type: 'json' };
import quizTimeCs from '../../packages/i18n/locales/cs/quiz-time.json' with { type: 'json' };
import quizPlayerCs from '../../packages/i18n/locales/cs/quiz-player.json' with { type: 'json' };
import quizResultsCs from '../../packages/i18n/locales/cs/quiz-results.json' with { type: 'json' };
import dashboardCs from '../../packages/i18n/locales/cs/dashboard.json' with { type: 'json' };
import peopleCs from '../../packages/i18n/locales/cs/people.json' with { type: 'json' };
import usageCs from '../../packages/i18n/locales/cs/usage.json' with { type: 'json' };
import docsCs from '../../packages/i18n/locales/cs/docs.json' with { type: 'json' };
import accessCs from '../../packages/i18n/locales/cs/access.json' with { type: 'json' };
import groupsCs from '../../packages/i18n/locales/cs/groups.json' with { type: 'json' };
import coursesCs from '../../packages/i18n/locales/cs/courses.json' with { type: 'json' };
import analyticsCs from '../../packages/i18n/locales/cs/analytics.json' with { type: 'json' };
import commonCs from '../../packages/i18n/locales/cs/common.json' with { type: 'json' };
import errorsCs from '../../packages/i18n/locales/cs/errors.json' with { type: 'json' };
import viewerCs from '../../packages/i18n/locales/cs/viewer.json' with { type: 'json' };

export const texts = {
  shell: shellCs,
  // The shell's pages whose texts load with them (#818).
  landing: landingCs,
  info: infoCs,
  profile: profileCs,
  tour: tourCs,
  study: studyCs,
  // The overview after sign-in (V11-10, a lazy page of the shell with its own namespace).
  dashboard: dashboardCs,
  // The admin's search for a person (#1061).
  people: peopleCs,
  // The admin's summary of use (#1061).
  usage: usageCs,
  docs: docsCs,
  models: modelsCs,
  chapters: chaptersCs,
  // Namespaces of the quizzes remote (M3-7 founded the files; M3-8, M3-9 and M3-10 fill their own).
  quizzes: quizzesCs,
  'quiz-editor': quizEditorCs,
  'quiz-time': quizTimeCs,
  'quiz-player': quizPlayerCs,
  'quiz-results': quizResultsCs,
  // Texts shared by every remote (@mish/ui filter texts: filterCombo, searchNotice of #409).
  common: commonCs,
  errors: errorsCs,
  viewer: viewerCs,
  // Groups and chapter access (V11-8, #120).
  access: accessCs,
  groups: groupsCs,
  // Courses (PV-4, #228).
  courses: coursesCs,
  // Teacher analytics (AN-5): chapter reach and model problem areas.
  analytics: analyticsCs,
};

/** A cs catalog text by reference `<namespace>:<dotted.key>` (features name texts this way). */
export function catalogText(ref: string): string {
  const [namespace, key] = ref.split(':');
  let value: unknown = (texts as Record<string, unknown>)[namespace ?? ''];
  for (const part of (key ?? '').split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  if (typeof value !== 'string') throw new Error(`no cs text ${ref}`);
  return value;
}

/**
 * A catalog message with its values put in: `{name}`, `{name, number}` (whole numbers) and a plural with branches of
 * plain words and `#`. Anything left unfilled throws, so that no step can compare with a half made text.
 */
export function formatText(message: string, values: Readonly<Record<string, string | number>>): string {
  const rules = new Intl.PluralRules('cs');
  const value = (name: string) => {
    if (values[name] === undefined) throw new Error(`no value for {${name}} of ${message}`);
    return String(values[name]);
  };
  const text = message
    .replace(/\{(\w+), plural, ((?:[\w=]+ \{[^{}]*\}\s*)+)\}/g, (_, name: string, branches: string) => {
      const byForm = new Map([...branches.matchAll(/([\w=]+) \{([^{}]*)\}/g)].map((m) => [m[1], m[2]]));
      const count = Number(value(name));
      const branch = byForm.get(`=${count}`) ?? byForm.get(rules.select(count)) ?? byForm.get('other')!;
      return branch.replaceAll('#', String(count));
    })
    .replace(/\{(\w+)(?:, number)?\}/g, (_, name: string) => value(name));
  if (text.includes('{')) throw new Error(`cannot format ${message}`);
  return text;
}

/** Catalog key of a remote start page's h1 where it is not `page.title` (courses: `page.*` is the course page, #381). */
const startTitleKey: Readonly<Record<string, string>> = { courses: 'list.title' };

/** The h1 of a remote's start page (its listing), in cs. */
export const startTitle = (remote: string): string => catalogText(`${remote}:${startTitleKey[remote] ?? 'page.title'}`);
