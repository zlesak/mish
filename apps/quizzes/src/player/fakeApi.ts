// Test helper (never imported by the app): a fake assessment API at the fetch level, so the real generated client and
// @mish/auth run, and attempt / result fixtures in the student's shape (no key anywhere: the API never sends one).
import { vi } from 'vitest';
import type { Attempt, AttemptQuestion, QuizResult } from '@mish/api-client/assessment';

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });

export const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

export interface FakeCall {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  headers: Headers;
}

export type Handler = (call: FakeCall) => Response | Promise<Response>;

/** Routes by `METHOD /path` (query ignored for matching, given to the handler). Unknown routes are 404. */
export function fakeApi(routes: Record<string, Handler>) {
  const calls: FakeCall[] = [];
  const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://app');
    const method = init?.method ?? 'GET';
    const call: FakeCall = {
      method,
      path: url.pathname,
      search: url.searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const handler = routes[`${method} ${url.pathname}`];
    return handler ? handler(call) : problem(404, 'NOT_FOUND');
  });
  const callsTo = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
  return { api, calls, callsTo, routes };
}

const item = (itemId: string, text: string) => ({ itemId, text });

/** One question of every type, in the order of the attempt (numbers from 1). */
export const questions: AttemptQuestion[] = [
  {
    questionId: 'q1',
    number: 1,
    type: 'SINGLE_CHOICE',
    questionText: 'Která kost je nejdelší?',
    points: 2,
    options: [item('a1', 'Femur'), item('a2', 'Tibia')],
  },
  {
    questionId: 'q2',
    number: 2,
    type: 'MULTIPLE_CHOICE',
    questionText: 'Které kosti jsou v noze?',
    points: 1,
    options: [item('b1', 'Femur'), item('b2', 'Ulna'), item('b3', 'Fibula')],
  },
  { questionId: 'q3', number: 3, type: 'OPEN_TEXT', questionText: 'Jak se jmenuje stehenní kost?', points: 1 },
  {
    questionId: 'q4',
    number: 4,
    type: 'MATCHING',
    questionText: 'Přiřaďte.',
    points: 3,
    leftItems: [item('l1', 'Trochanter major'), item('l2', 'Trochanter minor')],
    rightItems: [item('r2', 'm. iliopsoas'), item('r1', 'm. gluteus medius')],
  },
  {
    questionId: 'q5',
    number: 5,
    type: 'ORDERING',
    questionText: 'Seřaďte od hlavy.',
    points: 3,
    items: [item('o3', 'Tělo'), item('o1', 'Hlavice'), item('o2', 'Krček')],
  },
  {
    questionId: 'q6',
    number: 6,
    type: 'TEXTURE_CLICK',
    questionText: 'Označte oblast.',
    points: 3,
    textureId: 't-oblasti',
    model: {
      modelId: 'm1',
      version: 2,
      fileId: 'f-model',
      textures: [
        { textureId: 't-povrch', textureFileId: 'f-povrch', isPrimary: true },
        { textureId: 't-oblasti', textureFileId: 'f-oblasti', isPrimary: false },
      ],
    },
    letters: [
      { letter: 'A', color: '#00ff00' },
      { letter: 'B', color: '#0000ff' },
      { letter: 'C', color: '#ff0000' },
    ],
  },
];

export const timing = (remainingSeconds: number | null) => ({
  startedAt: '2026-11-30T10:00:00.000Z',
  deadline: remainingSeconds === null ? null : '2026-11-30T10:20:00.000Z',
  serverNow: '2026-11-30T10:05:00.000Z',
  remainingSeconds,
});

export const attempt = (over: Partial<Attempt> = {}): Attempt => ({
  ...timing(900),
  attemptId: 'a1',
  quizId: 'quiz1',
  number: 1,
  state: 'in-progress',
  questionCount: questions.length,
  answeredCount: 0,
  resultId: null,
  quizName: 'Kosti stehna',
  timeLimit: 20,
  maxAttempts: null,
  attemptsUsed: 1,
  questions,
  savedAnswers: [],
  ...over,
});

export const result = (over: Partial<QuizResult> = {}): QuizResult => ({
  id: 'r1',
  name: 'Kosti stehna',
  created: '2026-11-30T10:12:00.000Z',
  version: 1,
  quizId: 'quiz1',
  attemptId: 'a1',
  attemptNumber: 1,
  userId: 'bart-sub',
  chapterId: null,
  chapterName: null,
  completion: 'submitted',
  maxScore: 13,
  totalScore: 3,
  percentage: (3 / 13) * 100,
  showsCorrectAnswers: false,
  items: [
    {
      questionId: 'q1',
      outcome: 'correct',
      points: 2,
      maxPoints: 2,
      question: questions[0]!,
      answer: { type: 'SINGLE_CHOICE', itemId: 'a1' },
    },
    {
      questionId: 'q2',
      outcome: 'incorrect',
      points: 0,
      maxPoints: 1,
      question: questions[1]!,
      answer: { type: 'MULTIPLE_CHOICE', itemIds: ['b2'] },
    },
    {
      questionId: 'q3',
      outcome: 'correct',
      points: 1,
      maxPoints: 1,
      question: questions[2]!,
      answer: { type: 'OPEN_TEXT', text: 'femur' },
    },
    { questionId: 'q4', outcome: 'unanswered', points: 0, maxPoints: 3, question: questions[3]!, answer: null },
    {
      questionId: 'q5',
      outcome: 'incorrect',
      points: 0,
      maxPoints: 3,
      question: questions[4]!,
      answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] },
    },
    {
      questionId: 'q6',
      outcome: 'incorrect',
      points: 0,
      maxPoints: 3,
      question: questions[5]!,
      answer: { type: 'TEXTURE_CLICK', letter: 'B' },
    },
  ],
  ...over,
});
