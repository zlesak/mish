// PV-7 (MOD-031, MOD-032, ADR 0009 R88): what the impact dialog shows and when it opens, as pure rules.
import { describe, expect, it } from 'vitest';
import type { InputFileDesc } from '@mish/model-files';
import {
  areaNames,
  needsDialog,
  promotesOtherTexture,
  splitRelinked,
  targetsOf,
  toAreaMapping,
} from '../../src/form/impact';

const nothing = { quizzes: [], chapters: [], relinked: [], removed: [], added: [] };
const rel = (areaId: string, ...changes: ('color' | 'name' | 'texture')[]) => ({ textureId: 't', areaId, changes });

describe('needsDialog', () => {
  it('nothing, or areas with a new texture file only (NIT-3): no dialog', () => {
    expect(needsDialog(nothing)).toBe(false);
    expect(needsDialog({ ...nothing, relinked: [rel('a', 'texture'), rel('b', 'texture')] })).toBe(false);
  });
  it('S5: a recolour or a rename is never silent', () => {
    expect(needsDialog({ ...nothing, relinked: [rel('a', 'color')] })).toBe(true);
    expect(needsDialog({ ...nothing, relinked: [rel('a', 'name', 'texture')] })).toBe(true);
  });
  it('a removed area, a broken question or link opens it', () => {
    expect(needsDialog({ ...nothing, removed: [{ textureId: 't', areaId: 'a', name: 'A' }] })).toBe(true);
    expect(
      needsDialog({
        ...nothing,
        quizzes: [{ quizId: 'q', name: 'Q', questions: [{ questionId: 'x', number: 1, reason: 'AREA_REMOVED' }] }],
      }),
    ).toBe(true);
    expect(needsDialog({ ...nothing, chapters: [{ chapterId: 'c', name: null, links: 1 }] })).toBe(true);
  });
});

describe('splitRelinked (NIT-3)', () => {
  it('keeps the colour and name changes as rows and counts the texture-file-only ones', () => {
    const list = [rel('a', 'color', 'texture'), rel('b', 'texture'), rel('c', 'name'), rel('d', 'texture')];
    expect(splitRelinked(list)).toEqual({ shown: [list[0], list[2]], textureOnly: 2 });
  });
});

describe('targetsOf and toAreaMapping (MOD-031)', () => {
  it('offers only the new areas of the same texture', () => {
    const impact = {
      ...nothing,
      added: [
        { textureId: 't', color: '#ffffff', name: 'A' },
        { textureId: 'u', color: '#000000', name: 'B' },
      ],
    };
    expect(targetsOf(impact, 't')).toEqual([{ textureId: 't', color: '#ffffff', name: 'A' }]);
  });
  it('drops the areas left unassigned', () => {
    expect(toAreaMapping({ a: '#ffffff', b: '' })).toEqual([{ fromAreaId: 'a', toColor: '#ffffff' }]);
    expect(toAreaMapping({})).toEqual([]);
  });
});

describe('areaNames', () => {
  const model = {
    mainTexture: { id: 'm', name: 'Povrch' },
    otherTextures: [{ id: 't', name: 'Oblasti', areas: [{ areaId: 'a', color: '#ff0000', name: 'Lalok' }] }],
  };
  it('names an area and its texture from the model detail; unknown is null', () => {
    expect(areaNames(model, 't', 'a')).toEqual({ area: 'Lalok', texture: 'Oblasti' });
    expect(areaNames(model, 't', 'x')).toEqual({ area: null, texture: 'Oblasti' });
    expect(areaNames(undefined, 't', 'a')).toEqual({ area: null, texture: null });
  });
});

describe('promotesOtherTexture (DEVCR-PV-6 MINOR-3)', () => {
  const stored = {
    id: 'obj',
    senseType: 'MODEL' as const,
    relatedFiles: [
      { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE' as const },
      { id: 's-b', name: 'Oblasti', senseType: 'OTHER_TEXTURE' as const },
    ],
  };
  const tree = (main: { uploadId: string; name: string }, ...others: { uploadId: string; name: string }[]) =>
    ({
      uploadId: 'obj',
      fileSenseType: 'MODEL',
      relatedFiles: [
        { ...main, fileSenseType: 'MAIN_TEXTURE', relatedFiles: [] },
        ...others.map((o) => ({ ...o, fileSenseType: 'OTHER_TEXTURE', relatedFiles: [] })),
      ],
    }) as InputFileDesc;
  it('the same main texture, or a fresh file as the main one: no warning', () => {
    expect(promotesOtherTexture(tree({ uploadId: 's-main', name: 'Povrch' }), stored)).toBe(false);
    expect(promotesOtherTexture(tree({ uploadId: 'u-1', name: 'novy' }), stored)).toBe(false);
    expect(promotesOtherTexture(null, stored)).toBe(false);
  });
  it('a stored other texture made the main one warns', () => {
    expect(
      promotesOtherTexture(tree({ uploadId: 's-b', name: 'Oblasti' }, { uploadId: 's-main', name: 'Povrch' }), stored),
    ).toBe(true);
  });
  it('DEVCR-PV-7 NIT-1: a fresh main file only labelled like an other texture (which stays) does not warn', () => {
    expect(
      promotesOtherTexture(tree({ uploadId: 'u-2', name: 'Oblasti' }, { uploadId: 's-b', name: 'Oblasti' }), stored),
    ).toBe(false);
  });
});
