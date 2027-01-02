// What the history of a chapter carries for a comparison (CH-042, CH-079, CH-080; #869).
import { describe, expect, it } from 'vitest';
import {
  GetChapterVersionResponse,
  ListChapterVersionsResponse,
  SetChapterVersionLabelBody,
} from '../src/generated/chapters.zod';

describe('the version history of a chapter', () => {
  it('a version holds everything kept with the content', () => {
    const version = {
      version: 1,
      savedAt: '2027-01-02T10:00:00Z',
      savedBy: { id: 'a', name: null },
      name: 'Lebka',
      label: null,
      changes: null,
      description: null,
      content: { blocks: [] },
      mainModelId: 'm1',
      subchapterModels: [],
      mainAreas: [],
    };
    expect(GetChapterVersionResponse.safeParse(version).success).toBe(true);
    for (const field of ['description', 'content', 'mainModelId', 'subchapterModels', 'mainAreas', 'label', 'changes'])
      expect(GetChapterVersionResponse.safeParse({ ...version, [field]: undefined }).success, field).toBe(false);
  });

  it('the list takes 30 versions and names the current state besides them', () => {
    const entry = {
      version: 2,
      savedAt: '2027-01-02T10:00:00Z',
      savedBy: { id: 'a', name: null },
      name: 'Lebka',
      label: null,
      changes: { changes: 1, subchapters: 1, wordsAdded: 2, wordsRemoved: 0, wordsApproximate: false },
    };
    const page = (count: number) => ({
      total: count,
      page: 0,
      elements: Array.from({ length: count }, () => entry),
      current: { ...entry, changes: null },
    });
    expect(ListChapterVersionsResponse.safeParse(page(30)).success).toBe(true);
    expect(ListChapterVersionsResponse.safeParse(page(31)).success).toBe(false);
    expect(ListChapterVersionsResponse.safeParse({ ...page(1), current: undefined }).success).toBe(false);
  });

  it('a name is given or taken away', () => {
    expect(SetChapterVersionLabelBody.safeParse({ label: 'Před zkouškou' }).success).toBe(true);
    expect(SetChapterVersionLabelBody.safeParse({ label: null }).success).toBe(true);
    expect(SetChapterVersionLabelBody.safeParse({ label: '' }).success).toBe(false);
    expect(SetChapterVersionLabelBody.safeParse({}).success).toBe(false);
  });
});
