// Quizzes and models of the quiz editor's own scenarios (M3-8), created and removed through the API: the editor itself is
// tested through the UI (features/kvizy-tvorba.feature, specs/quiz-editor.spec.ts), this is the fast path for content that
// must exist before the page opens. Every quiz and model a scenario creates is deleted afterwards.
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { apiAs, createModelViaApi } from './api';
import { modelIdByName, seededModels } from './editor';
import { SEED_AREA } from './seed-chapter';
import { areaIdIn, type TextureWithAreas } from './areas';

export interface OwnQuiz {
  id: string;
  name: string;
  version: number;
}

/** What a stored quiz of the stack looks like as the editor reads it (`getQuizWithAnswers`), the fields the steps check. */
export interface StoredQuiz {
  id: string;
  name: string;
  version: number;
  state: 'draft' | 'published';
  questions: {
    questionId: string;
    type: string;
    questionText: string;
    options?: { itemId: string; text: string }[];
    key: Record<string, unknown>;
  }[];
}

export const quizName = (what: string) => `${what} (e2e) ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

const single = {
  type: 'SINGLE_CHOICE',
  questionText: 'Která část se kloubí s jamkou?',
  points: 2,
  options: [
    { itemId: 'o1', text: 'Hlavice' },
    { itemId: 'o2', text: 'Chocholík' },
  ],
  key: { type: 'SINGLE_CHOICE', correctItemId: 'o2' },
};

/** A draft quiz of alice's: one single-choice question (the correct option is the second), plus a texture question when asked. */
export async function createOwnQuiz(name: string, texture?: { modelId: string; textureId: string }): Promise<OwnQuiz> {
  const api = await apiAs('alice');
  try {
    // ADR 0009 R88: the key names the area by the stable id the processed model gave it.
    const areaId = texture
      ? areaIdIn(
          (
            (await (await api.get(`/api/models/${texture.modelId}`)).json()) as { otherTextures?: TextureWithAreas[] }
          ).otherTextures?.find((t) => t.id === texture.textureId),
          SEED_AREA.color,
        )
      : '';
    const response = await api.post('/api/quizzes', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        name,
        description: 'Koncept, který e2e sada vytvořila pro editor.',
        chapterId: null,
        timeLimit: 10,
        maxAttempts: null,
        showCorrectAnswers: false,
        questions: [
          single,
          ...(texture
            ? [
                {
                  type: 'TEXTURE_CLICK',
                  questionText: 'Označte severní pól.',
                  points: 1,
                  modelId: texture.modelId,
                  textureId: texture.textureId,
                  key: { type: 'TEXTURE_CLICK', areaId },
                },
              ]
            : []),
        ],
      },
    });
    expect(response.status(), `create quiz ${name}: ${await response.text()}`).toBe(201);
    const { id, version } = (await response.json()) as { id: string; version: number };
    return { id, name, version };
  } finally {
    await api.dispose();
  }
}

/** The quiz as its owner reads it, with the key. */
export async function readStoredQuiz(api: APIRequestContext, id: string): Promise<StoredQuiz> {
  const response = await api.get(`/api/quizzes/${id}/with-answers`);
  expect(response.ok(), `quiz ${id}: ${response.status()}`).toBe(true);
  return (await response.json()) as StoredQuiz;
}

/** Deletes quizzes by id with their current version (ignores ones already gone). */
export async function deleteQuizzes(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const api = await apiAs('alice');
  try {
    for (const id of ids) {
      const current = await api.get(`/api/quizzes/${id}/with-answers`);
      if (current.status() === 404) continue;
      const { version } = (await current.json()) as { version: number };
      await api.delete(`/api/quizzes/${id}?version=${version}`);
    }
  } finally {
    await api.dispose();
  }
}

/** The seeded draft model (unpublished by the warm-up) with its areas texture: what a quiz can still be saved with. */
export async function seededDraftModel(): Promise<{ modelId: string; textureId: string; name: string }> {
  const api = await apiAs('alice');
  try {
    const { names } = await seededModels(api);
    const modelId = await modelIdByName(api, names.draft);
    const detail = (await (await api.get(`/api/models/${modelId}`)).json()) as { otherTextures: { id: string }[] };
    return { modelId, textureId: detail.otherTextures[0]!.id, name: names.draft };
  } finally {
    await api.dispose();
  }
}

/** A published model of the scenario's own (fixture files, areas CSV), so unpublishing it disturbs no other test. */
export async function createOwnModel(name: string): Promise<{ modelId: string; textureId: string }> {
  const api = await apiAs('alice');
  try {
    const modelId = await createModelViaApi(api, { name, publish: true });
    const detail = (await (await api.get(`/api/models/${modelId}`)).json()) as { otherTextures: { id: string }[] };
    return { modelId, textureId: detail.otherTextures[0]!.id };
  } finally {
    await api.dispose();
  }
}

export async function unpublishModel(modelId: string): Promise<void> {
  const api = await apiAs('alice');
  try {
    const { version } = (await (await api.get(`/api/models/${modelId}`)).json()) as { version: number };
    const response = await api.post(`/api/models/${modelId}/unpublish`, { data: { version } });
    expect(response.ok(), `unpublish ${modelId}: ${response.status()}`).toBe(true);
  } finally {
    await api.dispose();
  }
}

/**
 * Deletes models of a scenario once the quizzes that use them are gone. The usage projection follows the quiz events
 * asynchronously, so MODEL_IN_USE can still answer for a moment: asked again a few times, then given up (a model left
 * behind is named after the scenario and harms nothing).
 */
export async function deleteModels(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const api = await apiAs('alice');
  try {
    for (const id of ids) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const current = await api.get(`/api/models/${id}`);
        if (current.status() === 404) break;
        const { version } = (await current.json()) as { version: number };
        const deleted = await api.delete(`/api/models/${id}?version=${version}`);
        if (deleted.status() !== 409 && deleted.status() !== 422) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  } finally {
    await api.dispose();
  }
}
