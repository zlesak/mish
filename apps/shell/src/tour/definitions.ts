// The guided tour's steps per role (#456). Each part has a version: raising it offers the tour again to the users who
// saw the older one (the seen state is per user and per part version, @mish/ui/tour). Step texts live in the catalog
// (tour:*, texts.ts); targets are `data-tour` names in the shell and the remotes. The tour changes no data: a
// step only shows a page and points at something on it; "Zkusit" is a link to the real page or form.
import type { Role } from '@mish/auth';
import { paths } from '../paths';
import { groupsPath, remotes } from '../remotes';

export type TourStepId =
  | 'welcome'
  | 'nav'
  | 'account'
  | 'models'
  | 'search'
  | 'chapters'
  | 'quizzes'
  | 'groups'
  | 'courses'
  | 'sharing'
  | 'myCourses'
  | 'reading'
  | 'model3d'
  | 'quizStart'
  | 'myResults'
  | 'adminTasks'
  | 'adminContent'
  | 'adminGroups';

export interface TourStepDefinition {
  id: TourStepId;
  /** The page the step is shown on (the shell navigates there first); none = wherever the user is. */
  route?: string;
  /** `data-tour` name of the element the step points at; none = the bubble explains without pointing (docked). */
  target?: string;
  /** "Zkusit": the real page or form. */
  tryHref?: string;
}

export interface TourPart {
  id: 'intro' | Role;
  version: number;
  steps: readonly TourStepDefinition[];
}

/** Navigation, search and the account menu: every role starts with it. */
export const intro: TourPart = {
  id: 'intro',
  version: 1,
  steps: [
    { id: 'welcome', route: paths.dashboard },
    { id: 'nav', route: paths.dashboard, target: 'nav' },
    { id: 'account', route: paths.dashboard, target: 'account' },
  ],
};

/**
 * The teacher's tour follows the main navigation from left to right, the order in which content is built in MISH
 * (#457): a model (a chapter cannot be saved without a main model, CH-004), the chapter, its quiz (it inherits the
 * chapter's visibility, CRS-007), the groups and then the course granted to a group (CRS-005), and last
 * sharing a chapter with a colleague (ADR 0010). The listings' search is shown on the first listing.
 */
export const teacher: TourPart = {
  id: 'teacher',
  version: 1,
  steps: [
    {
      id: 'models',
      route: remotes.models.basePath,
      target: 'models-create',
      tryHref: `${remotes.models.basePath}/new`,
    },
    { id: 'search', route: remotes.models.basePath, target: 'search' },
    {
      id: 'chapters',
      route: remotes.chapters.basePath,
      target: 'chapters-create',
      tryHref: `${remotes.chapters.basePath}/new`,
    },
    {
      id: 'quizzes',
      route: remotes.quizzes.basePath,
      target: 'quizzes-create',
      tryHref: `${remotes.quizzes.basePath}/new`,
    },
    { id: 'groups', route: groupsPath, target: 'groups-create' },
    {
      id: 'courses',
      route: remotes.courses.basePath,
      target: 'courses-create',
      tryHref: `${remotes.courses.basePath}/new`,
    },
    { id: 'sharing', route: remotes.chapters.basePath, target: 'chapters-list' },
  ],
};

/**
 * The student's tour: "Moje kurzy", reading a chapter, the 3D model, a quiz, "Moje výsledky". It opens no chapter, model
 * or quiz itself: opening one would record reading or viewing (learning records), and the tour changes no data. The
 * 3D step points at the models listing and says how the scene is used once a model is open.
 */
export const student: TourPart = {
  id: 'student',
  version: 1,
  steps: [
    { id: 'myCourses', route: remotes.courses.basePath, target: 'courses-join' },
    { id: 'reading', route: remotes.chapters.basePath, target: 'chapters-list' },
    { id: 'model3d', route: remotes.models.basePath, target: 'models-list' },
    { id: 'quizStart', route: remotes.quizzes.basePath, target: 'quizzes-list' },
    { id: 'myResults', route: `${remotes.quizzes.basePath}/results` },
  ],
};

/**
 * Only what an administrator has on top of the others: the block "Správa" of the overview, every chapter (and its
 * owner), every course and group.
 */
export const admin: TourPart = {
  id: 'admin',
  version: 2,
  steps: [
    { id: 'adminTasks', route: paths.dashboard, target: 'admin-tasks' },
    { id: 'adminContent', route: remotes.chapters.basePath, target: 'chapters-list' },
    { id: 'adminGroups', route: groupsPath },
  ],
};

export interface ComposedTour {
  steps: readonly TourStepDefinition[];
  /** The parts in it with their versions: the seen state of this user. */
  versions: Readonly<Record<string, number>>;
}

/**
 * One tour for the user's roles, without duplicates (a step id appears once, where it first appears). Every signed-in
 * user has `student` (the realm's default role, D1), so the student's part is for those who neither teach nor
 * administer. An administrator gets the admin part, after the teacher's when they also teach (D2: an admin is not a
 * teacher by that role).
 */
export function composeTour(roles: readonly Role[]): ComposedTour {
  const parts: TourPart[] = [intro];
  if (roles.includes('teacher')) parts.push(teacher);
  else if (roles.includes('student') && !roles.includes('admin')) parts.push(student);
  if (roles.includes('admin')) parts.push(admin);
  return combineParts(parts);
}

/** The parts' steps in order, each step id once (where it first appears), and every part's version. */
export function combineParts(parts: readonly TourPart[]): ComposedTour {
  const seen = new Set<TourStepId>();
  const steps: TourStepDefinition[] = [];
  for (const part of parts) {
    for (const step of part.steps) {
      if (seen.has(step.id)) continue;
      seen.add(step.id);
      steps.push(step);
    }
  }
  return { steps, versions: Object.fromEntries(parts.map((part) => [part.id, part.version])) };
}
