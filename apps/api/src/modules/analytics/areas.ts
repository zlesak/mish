import type { Db } from 'mongodb';
import { STATEMENTS_COLLECTION } from './statements';
import type { TextureQuestionRef } from './teacher-sources';

export interface ProblemArea {
  color: string;
  areaName: string | null;
  answerCount: number;
  errorShare: number;
}

export interface ModelProblemAreas {
  modelId: string;
  quizCount: number;
  areas: ProblemArea[];
}

interface Row {
  _id: { quiz: string; q: string; color: unknown; o: string };
  n: number;
}

const COLOR = /^#[0-9a-f]{6}$/;

/**
 * Problem areas of a model (R75 point 2, AN-028): the answers to texture questions of this model, from the completed
 * attempts (T1) of the quizzes in `questions` (the caller passes only quizzes the model's owner owns: a foreign quiz's
 * results are not the model owner's to see, R49), keyed by the colour the question had as the correct area (R43). The
 * statement carries the colour as the key token, so the area is known even when the quiz or the model was edited later.
 * Only the questions the quiz has over this model count. `errorShare` = share of `incorrect` and `unanswered`. No
 * threshold (the one deliberate exception to k >= 5, R77: the owner sees each of these results anyway); no learner is
 * ever named. `names`: the area names of one texture, null when it has none; an unknown colour is `areaName: null`.
 */
export async function modelProblemAreas(
  db: Db,
  modelId: string,
  questions: readonly TextureQuestionRef[],
  names: (textureId: string) => Promise<ReadonlyMap<string, string> | null>,
  excluded: readonly string[],
): Promise<ModelProblemAreas> {
  if (questions.length === 0) return { modelId, quizCount: 0, areas: [] };
  const textureOf = new Map(questions.map((q) => [`${q.quizId}\u0000${q.questionId}`, q.textureId]));
  const rows = await db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<Row>([
      {
        $match: {
          'o.t': 'quiz',
          v: 'completed',
          'c.quizId': { $in: [...new Set(questions.map((q) => q.quizId))] },
          ...(excluded.length > 0 ? { k: { $nin: [...excluded] } } : {}),
        },
      },
      { $unwind: '$r.q' },
      { $match: { 'r.q.id': { $in: [...new Set(questions.map((q) => q.questionId))] } } },
      {
        $group: {
          _id: {
            quiz: '$c.quizId',
            q: '$r.q.id',
            color: { $arrayElemAt: ['$r.q.key', 0] },
            o: '$r.q.o',
          },
          n: { $sum: 1 },
        },
      },
    ])
    .toArray();

  const byColor = new Map<string, { total: number; wrong: number; textures: Set<string> }>();
  const quizzes = new Set<string>();
  for (const { _id, n } of rows) {
    const texture = textureOf.get(`${_id.quiz}\u0000${_id.q}`);
    if (texture === undefined || typeof _id.color !== 'string' || !COLOR.test(_id.color)) continue;
    quizzes.add(_id.quiz);
    const entry = byColor.get(_id.color) ?? { total: 0, wrong: 0, textures: new Set<string>() };
    entry.total += n;
    if (_id.o !== 'correct') entry.wrong += n;
    entry.textures.add(texture);
    byColor.set(_id.color, entry);
  }

  const namesOf = new Map<string, ReadonlyMap<string, string> | null>();
  for (const texture of new Set(questions.map((q) => q.textureId))) namesOf.set(texture, await names(texture));
  const areas: ProblemArea[] = [...byColor].map(([color, e]) => ({
    color,
    areaName:
      [...e.textures]
        .sort()
        .map((tx) => namesOf.get(tx)?.get(color))
        .find((x) => x !== undefined) ?? null,
    answerCount: e.total,
    errorShare: e.wrong / e.total,
  }));
  areas.sort((a, b) => b.errorShare - a.errorShare || b.answerCount - a.answerCount || (a.color < b.color ? -1 : 1));
  return { modelId, quizCount: quizzes.size, areas };
}
