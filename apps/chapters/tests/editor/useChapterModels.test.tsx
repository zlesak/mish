// @vitest-environment jsdom
// The editor's model lookup on its own (#552): names, areas and the saved chapter's models while the history is open.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter } from '@mish/api-client/chapters';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { useChapterModels, type ChapterModelsInput } from '../../src/editor/useChapterModels';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';

const texture = {
  id: 'mask',
  name: 'Povrch',
  textureFileId: 't1',
  csvContent: '#ff0000;Velký chocholík\n',
  areas: [{ areaId: 'a-choch', color: '#ff0000', name: 'Velký chocholík' }],
};
const catalogue = [
  { id: 'femur', name: 'Stehenní kost', model: { id: 'f1' }, otherTextures: [texture] },
  { id: 'tibia', name: 'Holenní kost', model: { id: 'f2' }, otherTextures: [] },
];

let asked: string[][];
let status: number;
let gate: Promise<void> | null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  const ids = url.searchParams.getAll('ids');
  asked.push(ids);
  if (gate) await gate;
  return new Response(
    JSON.stringify(status === 200 ? catalogue.filter((m) => ids.includes(m.id)) : { status, code: 'INTERNAL_ERROR' }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
});

let i18n: I18n;
const t = (key: string) => i18n.t(`chapters:${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  asked = [];
  status = 200;
  gate = null;
});
afterEach(() => cleanup());

const nothing: ChapterModelsInput = { mainModelId: null, subModels: {}, chapter: undefined, historyOpen: false };

function lookup(input: Partial<ChapterModelsInput> = {}) {
  const client = testQueryClient();
  return renderHook((props: ChapterModelsInput) => useChapterModels(props), {
    initialProps: { ...nothing, ...input },
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </I18nextProvider>
    ),
  });
}

describe('useChapterModels', () => {
  it('a form without a model asks nothing and is ready', () => {
    const { result } = lookup();
    expect(result.current.modelIds).toEqual([]);
    expect(result.current.areasReady).toBe(true);
    expect(result.current.nameOf('femur')).toBe(t('editor.models.unknown'));
    expect(asked).toEqual([]);
  });

  it('asks once for each distinct model; a name is loading until the answer, then names and areas are there', async () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const { result } = lookup({ mainModelId: 'femur', subModels: { s1: 'tibia', s2: 'femur', s3: 'gone' } });
    expect(result.current.modelIds).toEqual(['femur', 'tibia', 'gone']);
    expect(result.current.areasReady).toBe(false);
    expect(result.current.nameOf('femur')).toBe(t('editor.models.loading'));
    release();
    await waitFor(() => expect(result.current.areasReady).toBe(true));
    expect(asked).toEqual([['femur', 'tibia', 'gone']]);
    expect(result.current.nameOf('tibia')).toBe('Holenní kost');
    expect(result.current.nameOf('gone')).toBe(t('editor.models.unknown'));
    expect(result.current.models.map((m) => m.id)).toEqual(['femur', 'tibia']);
    expect(result.current.areaName('femur', 'mask', 'a-choch')).toBe('Velký chocholík');
    expect(result.current.areaName('femur', 'mask', 'other')).toBe(t('editor.mainArea.unknown'));
    expect(result.current.error).toBeNull();
  });

  it('a new model: the old answer stays on screen, but is not an answer for the new one (#426)', async () => {
    const { result, rerender } = lookup({ mainModelId: 'femur' });
    await waitFor(() => expect(result.current.areasReady).toBe(true));
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    rerender({ ...nothing, mainModelId: 'tibia' });
    expect(result.current.areasReady).toBe(false);
    expect(result.current.nameOf('tibia')).toBe(t('editor.models.loading'));
    act(() => result.current.rememberName({ id: 'tibia', name: 'Z výběru' }));
    expect(result.current.nameOf('tibia')).toBe('Z výběru');
    release();
    await waitFor(() => expect(result.current.nameOf('tibia')).toBe('Holenní kost'));
  });

  it('a failed lookup: the error is given and the names are not available', async () => {
    status = 500;
    const { result } = lookup({ mainModelId: 'femur' });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.nameOf('femur')).toBe(t('editor.models.unknown'));
    expect(result.current.areasReady).toBe(false);
  });

  it('the saved chapter: only while the history is open, and only its models the form no longer has', async () => {
    const chapter = {
      id: 'c1',
      mainModelId: 'femur',
      subchapterModels: [{ headingBlockId: 's1', modelId: 'tibia' }],
      mainAreas: [
        { headingBlockId: null, textureId: 'mask', areaId: 'a-choch' },
        { headingBlockId: 's1', textureId: 'mask', areaId: 'a-choch' },
      ],
      content: { blocks: [{ id: 's1', type: 'header', data: { text: 'Hlavice', level: 1 } }] },
    } as unknown as Chapter;
    const input = { ...nothing, mainModelId: 'femur', chapter };
    const { result, rerender } = lookup(input);
    await waitFor(() => expect(result.current.areasReady).toBe(true));
    expect(result.current.savedSubchapterModels).toEqual([]);
    expect(result.current.savedMainAreas).toEqual([]);
    expect(asked).toEqual([['femur']]);
    rerender({ ...input, historyOpen: true });
    await waitFor(() => expect(result.current.savedSubchapterModels[0]?.model).toBe('Holenní kost'));
    expect(asked).toEqual([['femur'], ['tibia']]);
    expect(result.current.savedSubchapterModels).toEqual([
      { headingBlockId: 's1', title: 'Hlavice', model: 'Holenní kost' },
    ]);
    expect(result.current.savedMainAreas).toEqual([
      {
        headingBlockId: null,
        row: t('editor.models.intro'),
        area: 'Velký chocholík',
        lost: false,
        unchecked: false,
      },
      // The subchapter's saved model has no such area any more.
      { headingBlockId: 's1', row: 'Hlavice', area: t('editor.mainArea.unknown'), lost: true, unchecked: false },
    ]);
  });

  it('asks for at most 20 of the saved models (CH-029)', async () => {
    const chapter = {
      mainModelId: 'm0',
      subchapterModels: Array.from({ length: 30 }, (_, i) => ({ headingBlockId: `s${i}`, modelId: `m${i + 1}` })),
    } as unknown as Chapter;
    lookup({ chapter, historyOpen: true });
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toHaveLength(20);
  });
});
