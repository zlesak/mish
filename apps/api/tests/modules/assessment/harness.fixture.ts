// Shared harness of the assessment integration tests (Testcontainers Mongo replica set, the real kit guard, matrix,
// queue and outbox relay). The `quizzes` module is a fake of the agreed port (stage 1, PLAN-M3 §2.3); the clock is a
// movable fake (AR-05) so every time edge is exact to the millisecond.
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { expect } from 'vitest';
import { parse } from 'yaml';
import {
  DomainEventPublisher,
  KIT_MONGO,
  LearningEventPublisher,
  loadMatrix,
  OutboxRelay,
  type EventInput,
  QueueWorker,
  ServiceKitModule,
  type AppConfig,
  type Logger,
  type Principal,
  type ServiceKitOptions,
} from '@mish/service-kit';
import type { Quiz } from '@mish/quiz-core';
import type { ModelRef } from '@mish/quiz-core/attempt';
import type { Db, MongoClient } from 'mongodb';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { defaultFlagValues } from '@mish/flags';
import { ChaptersPublicApi, ChapterTextSearch, ChapterOutlineSource } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelAreaNames, ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../src/modules/models';
import { UsersPublicApi } from '../../../src/modules/users';
import { AssessmentModule, QuizzesForAssessment, type QuizForAttempt } from '../../../src/modules/assessment/index';
import { ASSESSMENT_CLOCK } from '../../../src/modules/assessment/time';

export const repoRoot = path.resolve(__dirname, '../../../../..');
export const matrix = loadMatrix();
/** Canary of the answer key (CONTEXT: low entropy, gitleaks-safe). */
export const K = 'KANAREK-1';
/** The correct texture area: a colour that appears nowhere else. */
export const AREA = '#ca1a1a';
/** The stable id of the correct area (ADR 0009 R88); the student never sees it (R50). */
export const AREA_ID = 'area-lalok';
/** The areas of m1/t1 with their ids and names (server only). */
export const AREAS = [
  { areaId: AREA_ID, color: AREA, name: 'Lalok' },
  { areaId: 'area-krk', color: '#00ff00', name: 'Krk' },
  { areaId: 'area-nos', color: '#0000ff', name: 'Nos' },
];

/** A quiz with every question type; every text field of the key carries the canary (S1). */
export function fullQuiz(over: Partial<Quiz> = {}): Quiz {
  const items = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ itemId: `${prefix}${i + 1}`, text: `${prefix.toUpperCase()} ${i + 1}` }));
  return {
    name: 'Kvíz o mozku',
    description: 'Popis',
    chapterId: 'ch-1',
    timeLimit: 15,
    maxAttempts: null,
    showCorrectAnswers: false,
    questions: [
      {
        questionId: 'q1',
        type: 'SINGLE_CHOICE',
        questionText: 'Jedna',
        points: 2,
        options: items('o1-', 3),
        key: { correctItemId: 'o1-2' },
      },
      {
        questionId: 'q2',
        type: 'MULTIPLE_CHOICE',
        questionText: 'Více',
        points: 3,
        options: items('o2-', 4),
        key: { correctItemIds: ['o2-1', 'o2-3'] },
      },
      {
        questionId: 'q3',
        type: 'OPEN_TEXT',
        questionText: 'Napiš',
        points: 4,
        key: { acceptableAnswers: [K, `${K} b`], exactMatch: false },
      },
      {
        questionId: 'q4',
        type: 'MATCHING',
        questionText: 'Přiřaď',
        points: 5,
        leftItems: items('l', 3),
        rightItems: items('r', 3),
        key: { correctMatches: { l1: 'r2', l2: 'r3', l3: 'r1' } },
      },
      {
        questionId: 'q5',
        type: 'ORDERING',
        questionText: 'Seřaď',
        points: 6,
        items: items('i', 5),
        key: { correctOrder: ['i3', 'i1', 'i5', 'i2', 'i4'] },
      },
      {
        questionId: 'q6',
        type: 'TEXTURE_CLICK',
        questionText: 'Klikni',
        points: 7,
        modelId: 'm1',
        textureId: 't1',
        key: { areaId: AREA_ID },
      },
    ],
    ...over,
  };
}

/** The model of q6 as getModelForQuiz + getAreas give it, with extra fields (CSV, names) that must never come out (S3). */
export const MODEL: ModelRef = {
  fileId: 'f1',
  version: 3,
  textures: [{ textureId: 't1', textureFileId: 'tf1', isPrimary: true }],
  areas: { t1: AREAS },
  ...({ csvContent: `${K},#ca1a1a`, areaNames: [K] } as object),
};

export interface FakeQuiz {
  quiz: Quiz;
  state: 'draft' | 'published';
  chapterAccess: boolean;
  ownerId: string | null;
  deleted: boolean;
  issues: QuizForAttempt['issues'];
  version: number;
  models: Map<string, ModelRef>;
}

/** Fake of the `quizzes` port (M3-4 shape). Visibility as getQuizSummary: a student sees only published + granted. */
export class FakeQuizzes extends QuizzesForAssessment {
  readonly quizzes = new Map<string, FakeQuiz>();
  calls = 0;

  put(quizId: string, over: Partial<FakeQuiz> = {}): FakeQuiz {
    const q: FakeQuiz = {
      quiz: fullQuiz(),
      state: 'published',
      chapterAccess: true,
      ownerId: 'alice',
      deleted: false,
      issues: [],
      version: 1,
      models: new Map([['m1', MODEL]]),
      ...over,
    };
    this.quizzes.set(quizId, q);
    return q;
  }

  async getQuizForAttempt(
    quizId: string,
    principal: Principal,
    options: { anyModel?: boolean } = {},
  ): Promise<QuizForAttempt | null> {
    this.calls += 1;
    const q = this.quizzes.get(quizId);
    if (q === undefined || q.deleted) return null;
    const sees =
      principal.roles.has('teacher') || principal.roles.has('admin') || (q.state === 'published' && q.chapterAccess);
    if (!sees) return null;
    return {
      quizId,
      name: q.quiz.name,
      state: q.state,
      chapterAccess: q.chapterAccess,
      chapterId: q.quiz.chapterId,
      chapterName: q.quiz.chapterId === null ? null : 'Mozek',
      ownerId: q.ownerId,
      // Extra fields on the questions (a future server field) must not reach a student either.
      quiz: { ...q.quiz, questions: q.quiz.questions.map((x) => ({ ...x, explanation: K }) as unknown as typeof x) },
      models: q.state === 'published' || options.anyModel === true ? q.models : new Map(),
      version: q.version,
      issues: q.issues,
    };
  }

  /** QZ-095: the limit in minutes an exception gives, by quiz and user. */
  readonly ownLimits = new Map<string, number>();

  async timeLimitFor(quizId: string, sub: string, timeLimit: number) {
    return this.ownLimits.get(`${quizId}/${sub}`) ?? timeLimit;
  }

  async ownTimeLimit(quizId: string, principal: Principal) {
    return this.ownLimits.get(`${quizId}/${principal.sub}`) ?? null;
  }

  async textPlaces(quizId: string) {
    const q = this.quizzes.get(quizId);
    if (q === undefined || q.deleted || q.quiz.chapterId === null) return null;
    const subchapters = new Map(
      q.quiz.questions.flatMap((x) => (x.subchapterId ? [[x.questionId, x.subchapterId] as const] : [])),
    );
    return { chapterId: q.quiz.chapterId, subchapters };
  }

  async currentQuestions(quizId: string) {
    const q = this.quizzes.get(quizId);
    return q === undefined || q.deleted ? null : q.quiz.questions;
  }

  async dueDate(quizId: string): Promise<Date | null | undefined> {
    const q = this.quizzes.get(quizId);
    if (q === undefined || q.deleted) return undefined;
    return q.quiz.dueAt ? new Date(q.quiz.dueAt) : null;
  }

  async showCorrectAnswers(quizId: string): Promise<boolean | null> {
    const q = this.quizzes.get(quizId);
    return q === undefined || q.deleted ? null : q.quiz.showCorrectAnswers;
  }
}

// ---------------------------------------------------------------- the real quizzes module's dependencies (stage 2)

/** Models for the real `quizzes` module: m1 is published with the texture t1 and the areas of MODEL (CSV not exposed). */
export const realModels = new Map<string, { published: boolean; areas: ModelAreas }>([
  ['m1', { published: true, areas: { t1: AREAS } }],
]);
export const fakeModelsApi = {
  getPublishedModels: async (ids: readonly string[]) => {
    const out: PublishedModelRef[] = [];
    for (const id of new Set(ids)) if (realModels.get(id)?.published) out.push({ id, name: `Model ${K}`, version: 3 });
    return out;
  },
  getAreas: async (id: string) => realModels.get(id)?.areas ?? null,
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (realModels.has(id) ? [[id, `Model ${K}`] as const] : []))),
  // Any state, as the real one: the caller decides publication (`getPublishedModels`).
  getModelForQuiz: async (id: string) =>
    realModels.has(id)
      ? {
          modelId: id,
          version: 3,
          fileId: 'f1',
          textures: [{ textureId: 't1', textureFileId: 'tf1', isPrimary: true }],
        }
      : null,
} as unknown as ModelsPublicApi;

/** AN-023: the area names of the models port, by model and texture (the real one reads the model's CSV). */
export const areaNamesByTexture = new Map<string, Map<string, string>>([
  [
    'm1/t1',
    new Map([
      [AREA_ID, 'Lalok'],
      ['area-krk', 'Krk'],
    ]),
  ],
]);
export const fakeAreaNames = {
  getAreaNames: async (modelId: string, textureId: string) => areaNamesByTexture.get(`${modelId}/${textureId}`) ?? null,
} as unknown as ModelAreaNames;

/** Chapters for the real `quizzes` module: ch-1 readable by everyone, ch-carol by carol alone, ch-hidden by nobody. */
export const fakeChaptersApi = {
  iterateChaptersForIndex: async function* () {},
  getChapterForIndex: async () => null,
  filterReadable: async (p: Principal, ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => id === 'ch-1' || (id === 'ch-carol' && p.sub === 'carol')),
  readableQuickChapters: async () => [],
  getChapterNames: async (ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (id === 'ch-1' || id === 'ch-hidden' ? [[id, 'Mozek'] as const] : []))),
  joinRight: async () => 'allowed',
} as unknown as ChaptersPublicApi;

/** QZ-094: the subchapters each chapter has now; a test renames, removes or adds them here. */
export const chapterOutlines = new Map<string, { id: string; title: string }[]>();
export const fakeOutlines: ChapterOutlineSource = {
  getOutline: async (id: string) => {
    const subchapters = chapterOutlines.get(id);
    return subchapters === undefined ? null : { ownerId: 'alice', subchapters };
  },
};

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class NoTextSearchModule {}

/** Test key of the learner pseudonym (low entropy, gitleaks-safe). */
export const TEST_LEARNER_KEY = 'mish-test-learner-key-0000000000000000';
/** The flag `analytics.collect` as the tests set it (off by default, as in production; AN-007). */
export const learningSwitch = { collect: false };

/**
 * The kit's LearningEventPublisher as the global `analytics` module provides it in the app (the module itself may not be
 * imported outside app.module, a test pins that), bound to the switch above instead of the flag.
 */
@Global()
@Module({
  providers: [
    {
      provide: LearningEventPublisher,
      inject: [DomainEventPublisher],
      useFactory: (events: DomainEventPublisher) =>
        new LearningEventPublisher(events, {
          key: TEST_LEARNER_KEY,
          release: 'test',
          enabled: () => learningSwitch.collect,
        }),
    },
  ],
  exports: [LearningEventPublisher],
})
class LearningTestModule {}

export const NAMES = new Map([
  ['bart', 'Bart Student'],
  ['bert', 'Bert Student'],
  ['alice', 'Alice Učitelka'],
]);
export const fakeUsers: UsersPublicApi = Object.assign(Object.create(UsersPublicApi.prototype) as UsersPublicApi, {
  isTeacher: async (sub: string) => sub === 'alice' || sub === 'dana',
  displayNames: async (ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (NAMES.has(id) ? [[id, NAMES.get(id)!] as const] : []))),
  erase: async () => undefined,
});

/** A movable clock; the base is far in the real past, so close jobs are due for the real-time queue at once. */
export class FakeClock {
  ms = Date.parse('2026-01-15T10:00:00.000Z');
  private readonly script: number[] = [];
  readonly now = (): Date => {
    // A scripted sequence: each read takes the next instant, the last one stays (time passing mid-request).
    if (this.script.length > 0) this.ms = (this.script.length > 1 ? this.script.shift() : this.script[0])!;
    return new Date(this.ms);
  };
  set(iso: string): void {
    this.script.length = 0;
    this.ms = Date.parse(iso);
  }
  /** The next reads of the clock return these instants in order; the last one stays. */
  reads(...iso: string[]): void {
    this.script.length = 0;
    this.script.push(...iso.map((i) => Date.parse(i)));
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

/**
 * The kit's test helpers, handed in by the test files: only *.test.ts may import @mish/service-kit/testing (ESLint
 * rule: a local token issuer that signs anything must never be importable from anything else).
 */
export interface TestKit {
  readonly captureLogger: () => { readonly logger: Logger; raw(): string; lines(): Record<string, unknown>[] };
  readonly createTestIssuer: () => Promise<{
    readonly keys: NonNullable<ServiceKitOptions['keys']>;
    token(o?: { sub?: string; roles?: string[] }): Promise<string>;
  }>;
  readonly testConfig: (overrides?: Readonly<Record<string, string>>) => AppConfig;
  readonly testDatabase: (
    url: string,
    options?: { readonly maxPoolSize?: number },
  ) => Promise<{ readonly db: Db; readonly url: string; close(): Promise<void> }>;
}

export interface Harness {
  readonly t: Awaited<ReturnType<TestKit['testDatabase']>>;
  readonly app: INestApplication;
  readonly issuer: Awaited<ReturnType<TestKit['createTestIssuer']>>;
  readonly quizzes: FakeQuizzes;
  readonly clock: FakeClock;
  readonly log: ReturnType<TestKit['captureLogger']>;
  readonly http: () => ReturnType<typeof request>;
  readonly auth: (sub: string, roles: string[]) => Promise<Record<string, string>>;
  readonly db: () => MongoClient;
  /** Delivers outbox events until none is due (the owner projection). */
  readonly relay: () => Promise<void>;
  /** Publishes a quizzes event as M3-4 would (outbox in a transaction). */
  readonly publish: (type: 'QuizChanged' | 'QuizDeleted', data: Record<string, unknown>) => Promise<void>;
  readonly worker: () => QueueWorker;
  close(): Promise<void>;
}

/**
 * `fake`: the quizzes port is FakeQuizzes (stage-1 tests, every quiz state at hand). `real`: the real QuizzesModule
 * behind the port (stage 2: quizzes created and published over HTTP), only its own dependencies faked.
 */
export async function startHarness(
  mongoUrl: string,
  { captureLogger, createTestIssuer, testConfig, testDatabase }: TestKit,
  mode: 'fake' | 'real' = 'fake',
  /** The real `chapters` module over chapters a test stores, in place of the fake chapters and outlines. */
  chapters: 'fake' | 'real' = 'fake',
): Promise<Harness> {
  const t = await testDatabase(mongoUrl, { maxPoolSize: 60 });
  await runMigrations({ url: t.url });
  const issuer = await createTestIssuer();
  const quizzes = new FakeQuizzes();
  const clock = new FakeClock();
  const log = captureLogger();
  const builder = Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      LearningTestModule,
      FlagsModule.forRoot(defaultFlagValues()),
      AssessmentModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModelsApi)
    .overrideProvider(ModelAreaNames)
    .useValue(fakeAreaNames)
    .overrideProvider(UsersPublicApi)
    .useValue(fakeUsers)
    .overrideProvider(ASSESSMENT_CLOCK)
    .useValue(clock.now);
  if (chapters === 'fake') {
    builder.overrideProvider(ChaptersPublicApi).useValue(fakeChaptersApi);
    builder.overrideProvider(ChapterOutlineSource).useValue(fakeOutlines);
  }
  if (mode === 'fake') builder.overrideProvider(QuizzesForAssessment).useValue(quizzes);
  const ref = await builder.compile();
  const app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
  const mongo = app.get<MongoClient>(KIT_MONGO);
  const relay = app.get(OutboxRelay);
  const publisher = app.get(DomainEventPublisher);
  return {
    t,
    app,
    issuer,
    quizzes,
    clock,
    log,
    http: () => request(app.getHttpServer()),
    auth: async (sub, roles) => ({ Authorization: `Bearer ${await issuer.token({ sub, roles })}` }),
    db: () => mongo,
    relay: async () => {
      while (await relay.runOnce());
    },
    publish: async (type, data) => {
      const session = mongo.startSession();
      try {
        await session.withTransaction(() =>
          publisher.publish(session, {
            type,
            version: 1,
            aggregate: { type: 'quiz', id: String(data['quizId']) },
            data,
          } as EventInput),
        );
      } finally {
        await session.endSession();
      }
    },
    worker: () => app.get(QueueWorker),
    close: async () => {
      await app.close();
      await t.close();
    },
  };
}

// ------------------------------------------------------------------------------------------------------ contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'quiz.yaml', 'assessment.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
/** The response validates against an assessment.yaml schema. */
export function expectShape(name: string, body: unknown): void {
  const validate = ajv.getSchema(`https://mish.test/api/assessment.yaml#/components/schemas/${name}`);
  if (validate === undefined) throw new Error(`no schema ${name}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
}
export function expectProblem(body: unknown): void {
  const validate = ajv.getSchema('https://mish.test/api/common.yaml#/components/schemas/Problem');
  expect(validate!(body), JSON.stringify(validate!.errors)).toBe(true);
}

/** The letter of the attempt that stands for `color` in question q6. */
export function letterFor(
  attempt: { questions: { questionId: string; letters?: { letter: string; color: string }[] }[] },
  color = AREA,
): string {
  return attempt.questions.find((q) => q.questionId === 'q6')!.letters!.find((l) => l.color === color)!.letter;
}

/** Every answer correct, in the attempt's own letters. */
export function correctAnswers(attempt: Parameters<typeof letterFor>[0]) {
  return [
    { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } },
    { questionId: 'q2', answer: { type: 'MULTIPLE_CHOICE', itemIds: ['o2-3', 'o2-1'] } },
    { questionId: 'q3', answer: { type: 'OPEN_TEXT', text: '  kanarek-1 ' } },
    { questionId: 'q4', answer: { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3', l3: 'r1' } } },
    { questionId: 'q5', answer: { type: 'ORDERING', order: ['i3', 'i1', 'i5', 'i2', 'i4'] } },
    { questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterFor(attempt) } },
  ];
}
