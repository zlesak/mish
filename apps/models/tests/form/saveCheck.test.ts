// A press that waits until the form holds what came meanwhile (saveCheck.ts).
import { describe, expect, it } from 'vitest';
import { overtook, type Resume } from '../../src/form/saveCheck';

const entries: unknown[] = [];
const picked: unknown[] = [];

describe('overtook', () => {
  it.each([
    ['nothing came', true, [entries, picked], false],
    ['a file was picked', true, [entries, [{}]], true],
    ['a file left', true, [[{}], picked], true],
    ['the form was left', false, [[{}], [{}]], false],
  ] as const)('%s', (_, open, now, goesOnLater) => {
    const resumeRef: { current: Resume } = { current: undefined };
    const waits = { isOpen: () => open, pressed: [entries, picked] as const, now, resumeRef, warnings: [] };
    expect(overtook(true, waits)).toBe(goesOnLater);
    expect(resumeRef.current !== undefined).toBe(goesOnLater);
  });
});
