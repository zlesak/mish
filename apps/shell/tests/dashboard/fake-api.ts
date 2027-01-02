// A fake API for the dashboard's component tests: `fetch` answers by path, every request is recorded so a test can say
// what was asked (query parameters included) and how many calls the page made (R55: at most 8).
import { vi } from 'vitest';

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const problem = (status: number, code = 'INTERNAL_ERROR') =>
  json({ type: 'about:blank', title: code, status, code }, status);

export const page = <T>(elements: T[], total = elements.length) => ({ elements, total, page: 0, size: 20 });

export type Handler = (url: URL) => Response | Promise<Response>;

/** `fetch` stand-in: `handlers` by pathname (a path nobody listed is 404, which a test then notices as an extra call). */
export function fakeApi(handlers: Record<string, Handler>) {
  const spy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://app');
    const handler = handlers[url.pathname];
    return handler ? handler(url) : problem(404, 'NOT_FOUND');
  });
  const all = () => spy.mock.calls.map(([u]) => new URL(String(u), 'https://app'));
  const requests = (path: string) => all().filter((u) => u.pathname === path);
  return { spy, requests, all };
}

// Fixtures in the shape of the contract (docs/api/*.yaml).
export const chapter = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  state: 'published',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  created: '2026-11-01T10:00:00Z',
  updated: '2026-11-20T10:00:00Z',
  version: 1,
  ...over,
});

export const quiz = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  state: 'published',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  created: '2026-11-01T10:00:00Z',
  updated: '2026-11-21T10:00:00Z',
  version: 1,
  chapterId: null,
  chapterName: null,
  timeLimit: 15,
  maxAttempts: null,
  showCorrectAnswers: false,
  questionCount: 10,
  maxScore: 10,
  hasTextureQuestion: false,
  ...over,
});

export const result = (id: string, quizId: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  quizId,
  attemptId: `a-${id}`,
  attemptNumber: 1,
  userId: 'bart-sub',
  chapterId: null,
  chapterName: null,
  completion: 'submitted',
  maxScore: 10,
  totalScore: 8,
  percentage: 80,
  created: '2026-11-22T10:00:00Z',
  version: 1,
  ...over,
});

export const attempt = (attemptId: string, quizId: string, quizName: string, over: Record<string, unknown> = {}) => ({
  attemptId,
  quizId,
  quizName,
  number: 1,
  state: 'in-progress',
  questionCount: 8,
  answeredCount: 4,
  resultId: null,
  startedAt: '2026-11-23T10:00:00.000Z',
  deadline: '2026-11-23T10:15:00.000Z',
  serverNow: '2026-11-23T10:03:00.000Z',
  remainingSeconds: 720,
  ...over,
});

export const reading = (chapterId: string, name: string, over: Record<string, unknown> = {}) => ({
  chapter: chapter(chapterId, name),
  progress: {
    chapterId,
    lastSubchapterId: 'sub-3',
    readSubchapterIds: Array.from({ length: 14 }, (_, i) => `sub-${i}`),
    lastVisited: '2026-11-23T19:14:00Z',
  },
  subchapterCount: 32,
  ...over,
});

export const overview = (quizId: string, over: Record<string, unknown> = {}) => ({
  quizId,
  quizName: 'Kosti stehna',
  attemptCount: 14,
  studentCount: 12,
  averagePercentage: 72.4,
  distribution: [],
  questions: [
    {
      questionId: 'q1',
      number: 1,
      wordingId: 'w1',
      earlierWording: false,
      questionText: 'Jedna',
      type: 'SINGLE_CHOICE',
      resultCount: 14,
      correctShare: 0.9,
      unansweredShare: 0,
    },
    {
      questionId: 'q2',
      number: 2,
      wordingId: 'w2',
      earlierWording: false,
      questionText: 'Dvě',
      type: 'SINGLE_CHOICE',
      resultCount: 14,
      correctShare: 0.38,
      unansweredShare: 0.1,
    },
    {
      questionId: 'q3',
      number: 3,
      wordingId: 'w3',
      earlierWording: false,
      questionText: 'Tři',
      type: 'SINGLE_CHOICE',
      resultCount: 14,
      correctShare: 0.7,
      unansweredShare: 0,
    },
  ],
  ...over,
});

/** The body of `GET /analytics/me/summary` ("Moje studium", AN-6); nothing read, nothing finished by default. */
export const studySummary = (over: Record<string, unknown> = {}) => ({
  chapters: { inProgress: 0, completed: 0 },
  weakSpots: [],
  recommendations: [],
  quizAverages: [],
  ...over,
});

/** A course of `listCourses` (docs/api/course.yaml; the listing may leave `chapters` out). */
export const course = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  state: 'published',
  ownerIds: ['alice-sub'],
  chapterIds: ['c1', 'c2'],
  version: 1,
  ...over,
});
