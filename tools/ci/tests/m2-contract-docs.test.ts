// Static checks of what the M2 contract promises in prose and YAML (ADR 0005, DEVCR-M2-1), so the promises the V2
// items build on cannot silently regress: event ordering and tombstones (MAJOR 2), the upload's 422 (MINOR 4), the
// processing code apart from a pending scan (MINOR 1), the 20-model cap (MINOR 5) and the usage that hides foreign
// quizzes (MINOR 3).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
type Doc = { paths: Record<string, Record<string, { responses: Record<string, unknown>; description?: string }>> };
const model = parse(read('docs/api/model.yaml')) as Doc & {
  components: { schemas: Record<string, { required?: string[] }> };
};
const events = read('docs/events.md');

/** The table row of an event in docs/events.md. */
const eventRow = (type: string) => events.split('\n').find((line) => line.startsWith(`| \`${type}\` |`)) ?? '';

describe('docs/events.md (W7: the outbox does not keep order)', () => {
  it('does not promise per-aggregate order and states the opposite', () => {
    expect(events).not.toMatch(/v pořadí zápisu/);
    expect(events).toMatch(/Pořadí není zaručené, ani v rámci agregátu/);
  });

  it.each(['ChapterDeleted', 'ModelDeleted'])('%s carries the aggregate version for the tombstone', (type) => {
    expect(eventRow(type)).toMatch(/`version` \(poslední \+ 1, náhrobek\)/);
  });

  it('tells consumers to keep a tombstone and to test a delete overtaking a delayed change', () => {
    expect(events).toMatch(/náhrobek\*\* \(`id`, `deletedAtVersion`\)/);
    expect(events).toMatch(/smazání předběhne opožděnou změnu/);
  });
});

describe('model.yaml promises', () => {
  it('uploadModelFile answers 422 (IDEMPOTENCY_KEY_MISMATCH) and compares a streamed body by hash', () => {
    const upload = model.paths['/models/uploads']!['post']!;
    expect(Object.keys(upload.responses)).toContain('422');
    expect(upload.description).toMatch(/SHA-256/);
  });

  it('publishModel reports running processing as MODEL_PROCESSING, not as a pending scan', () => {
    const publish = model.paths['/models/{modelId}/publish']!['post']!;
    expect(publish.description).toMatch(/409 MODEL_PROCESSING/);
    expect(publish.description).not.toMatch(/FILE_SCAN_PENDING/);
  });

  it('updateModel always answers 202 with an operation (one client path, NIT 2)', () => {
    expect(Object.keys(model.paths['/models/{modelId}']!['put']!.responses).filter((c) => c.startsWith('2'))).toEqual([
      '202',
    ]);
  });

  it('model usage lists only quizzes the caller may read, the rest as a count', () => {
    expect(model.components.schemas['ModelUsage']?.required).toContain('hiddenQuizzes');
  });

  it('the batch read fits one chapter (20 = CH-029)', () => {
    expect(read('docs/api/model.yaml')).toMatch(/maxItems: 20/);
    expect(read('docs/domain-rules.md')).toMatch(/^\| CH-029 \| Kapitola má nejvýš 20 různých modelů/m);
  });
});
