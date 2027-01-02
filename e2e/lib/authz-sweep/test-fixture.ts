// A sweep fixture without a stack for the unit tests of matrix.ts and cells.ts: one object of every class the real
// fixture (fixture.ts) has, with fixed ids. Test helper only.
import type { SweepFixture } from './matrix';
import type {
  ChapterObject,
  CourseObject,
  GroupObject,
  Identity,
  IdentityName,
  ModelObject,
  QuizObject,
  TestObject,
} from './oracle';

const id = (n: number) => n.toString(16).padStart(24, '0');
const sub = (name: IdentityName) => `sub-${name}`;
const who = (name: IdentityName, roles: Identity['roles'], groups: string[] = []): Identity => ({
  name,
  roles,
  sub: name === 'anonymous' ? null : sub(name),
  groups,
});
const EMPTY = { owner: '', owners: [], state: 'published', grants: [], versions: [], chapters: [], roles: [] };
const missing = <T extends TestObject>(kind: T['kind'], n: number) =>
  ({
    ...EMPTY,
    usedBy: [],
    historyOf: [],
    fileId: id(0),
    pictureId: id(0),
    textureId: id(0),
    kind,
    cls: 'nonexistent',
    id: id(n),
    missing: true,
  }) as unknown as T;
const malformed = <T extends TestObject>(kind: T['kind']) =>
  ({
    ...EMPTY,
    usedBy: [],
    historyOf: [],
    fileId: id(0),
    pictureId: id(0),
    textureId: id(0),
    kind,
    cls: 'malformed',
    id: 'bad~id',
    malformed: true,
  }) as unknown as T;

export const GROUP_ALICE = id(901);
export const GROUP_DANA = id(902);

export function testFixture(): SweepFixture {
  const chapter = (
    cls: string,
    n: number,
    owner: IdentityName,
    state: 'draft' | 'published',
    grants: ChapterObject['grants'],
    versions: number[] = [],
    collaborators: ChapterObject['collaborators'] = [],
  ): ChapterObject => ({
    kind: 'chapter',
    cls,
    id: id(n),
    owner: sub(owner),
    state,
    grants,
    versions,
    collaborators,
  });
  const chapters = {
    all: chapter('alice-published-all', 1, 'alice', 'published', [{ type: 'all' }], [1]),
    group: chapter('alice-published-group', 2, 'alice', 'published', [{ type: 'group', groupId: GROUP_ALICE }]),
    // As the stack fixture: dana co-authors alice's history chapter (ADR 0010 R106, #394).
    draft: chapter('alice-draft-history', 3, 'alice', 'draft', [], [1, 2], [{ userId: sub('dana'), right: 'edit' }]),
    dana: chapter('dana-published-group', 4, 'dana', 'published', [{ type: 'group', groupId: GROUP_DANA }]),
    danaDraft: chapter('dana-draft', 5, 'dana', 'draft', []),
  };
  const model = (cls: string, n: number, owner: IdentityName, state: 'draft' | 'published'): ModelObject => ({
    kind: 'model',
    cls,
    id: id(n),
    owner: sub(owner),
    state,
    fileId: id(n + 1000),
    pictureId: id(n + 2000),
    textureId: `texture-${n}`,
  });
  const quiz = (
    cls: string,
    n: number,
    owner: IdentityName,
    state: 'draft' | 'published',
    c: ChapterObject | null,
  ): QuizObject => ({
    kind: 'quiz',
    cls,
    id: id(n),
    owner: sub(owner),
    state,
    chapter: c,
    showCorrectAnswers: false,
  });
  const quizzes = {
    alice: quiz('alice-published-all', 31, 'alice', 'published', chapters.all),
    draft: quiz('alice-draft', 32, 'alice', 'draft', null),
    dana: quiz('dana-published-group', 33, 'dana', 'published', chapters.dana),
  };
  const groups: GroupObject[] = [
    { kind: 'group', cls: 'alice', id: GROUP_ALICE, owner: sub('alice'), source: 'manual' },
    { kind: 'group', cls: 'dana', id: GROUP_DANA, owner: sub('dana'), source: 'manual' },
  ];
  const courses: CourseObject[] = [
    {
      kind: 'course',
      cls: 'alice-published',
      id: id(41),
      owners: [sub('alice')],
      state: 'published',
      chapters: [chapters.all],
    },
    {
      kind: 'course',
      cls: 'dana-published',
      id: id(42),
      owners: [sub('dana')],
      state: 'published',
      chapters: [chapters.dana],
    },
  ];
  const models = [
    model('alice-published', 11, 'alice', 'published'),
    model('alice-draft', 12, 'alice', 'draft'),
    model('dana-published', 13, 'dana', 'published'),
  ];
  const identities: Record<IdentityName, Identity> = {
    anonymous: who('anonymous', []),
    bart: who('bart', ['student'], [GROUP_ALICE]),
    erik: who('erik', ['student']),
    member: who('member', ['student'], [GROUP_DANA]),
    alice: who('alice', ['student', 'teacher']),
    dana: who('dana', ['student', 'teacher']),
    carol: who('carol', ['student', 'admin']),
  };
  const nonexistentChapter = missing<ChapterObject>('chapter', 99);
  const nonexistentGroup = missing<GroupObject>('group', 98);
  const nonexistentCourse = missing<CourseObject>('course', 97);
  const nonexistentModel = missing<ModelObject>('model', 96);
  return {
    identities,
    objects: {
      chapter: [...Object.values(chapters), nonexistentChapter, malformed('chapter')],
      model: [...models, nonexistentModel, malformed('model')],
      quiz: [...Object.values(quizzes), missing('quiz', 95), malformed('quiz')],
      attempt: [
        { kind: 'attempt', cls: 'bart', id: id(51), user: sub('bart') },
        missing('attempt', 94),
        malformed('attempt'),
      ],
      result: [
        { kind: 'result', cls: 'bart', id: id(52), user: sub('bart'), quiz: quizzes.alice },
        missing('result', 93),
        malformed('result'),
      ],
      course: [...courses, nonexistentCourse, malformed('course')],
      group: [...groups, nonexistentGroup, malformed('group')],
      operation: [
        { kind: 'operation', cls: 'alice-upload', id: 'op-upload', initiator: sub('alice'), type: 'file-check' },
        { kind: 'operation', cls: 'carol-export', id: 'op-export', initiator: sub('carol'), type: 'analytics-export' },
        missing('operation', 92),
        malformed('operation'),
      ],
      image: [
        { kind: 'image', cls: 'alice-live-all', id: id(61), usedBy: [chapters.all], historyOf: [] },
        missing('image', 91),
        malformed('image'),
      ],
      guide: [{ kind: 'guide', cls: 'student+teacher+admin', id: 'dashboard', roles: ['student', 'teacher', 'admin'] }],
      'doc-image': [{ kind: 'doc-image', cls: 'teacher+admin', id: 'groups.webp', roles: ['teacher', 'admin'] }],
      import: [{ kind: 'import', cls: 'new', id: '', target: null }],
    },
    params: { searchTerm: 'autorizace', anyQuiz: quizzes.alice.id, anyModel: models[0]!.id, anyPerson: 'bart-sub' },
    filters: {
      quizOf: {
        anonymous: quizzes.alice,
        bart: quizzes.alice,
        erik: quizzes.alice,
        member: quizzes.alice,
        alice: quizzes.alice,
        carol: quizzes.alice,
        dana: quizzes.dana,
      },
      groups: [groups[0]!, groups[1]!, nonexistentGroup],
      courses: [courses[0]!, courses[1]!, nonexistentCourse],
    },
    grantTargets: {
      chapters: [chapters.draft, chapters.danaDraft, nonexistentChapter],
      courses: [...courses, nonexistentCourse],
      groups: [...groups, nonexistentGroup],
    },
    importTargets: [chapters.draft, chapters.danaDraft, nonexistentChapter],
    heatmapModels: [models[0]!, models[2]!, nonexistentModel],
    zip: Buffer.alloc(22),
  };
}
