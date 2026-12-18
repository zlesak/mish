// zlesak/mish#391: the contract states the length the server enforces, so the generated client (and the listing's
// search field) can keep a query within it instead of sending one the API refuses with 400 TOO_BIG. Each listing
// module checks its own query schema against docs/api with this helper. Never part of the build (tsconfig.build.json
// excludes *.fixture.ts).
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (file: string): unknown => parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8'));

interface Operation {
  operationId?: string;
  parameters?: unknown[];
}

/** Structurally a zod object schema (shared code imports no module). */
interface QuerySchema {
  safeParse(value: unknown): { success: boolean };
}

/**
 * Tests that `operationId` in `file` takes common.yaml `SearchText`, that its `maxLength` is set, and that the module's
 * query schema accepts exactly that many characters and refuses one more.
 */
export function itEnforcesSearchTextMaxLength(file: string, operationId: string, schema: QuerySchema): void {
  it(`#391 ${file} ${operationId}: searchText maxLength in the contract = the limit the API enforces`, () => {
    const doc = read(file) as { paths: Record<string, Record<string, Operation>> };
    const op = Object.values(doc.paths)
      .flatMap((p) => Object.values(p))
      .find((o) => o.operationId === operationId);
    expect(op?.parameters).toContainEqual({ $ref: './common.yaml#/components/parameters/SearchText' });
    const common = read('common.yaml') as {
      components: { parameters: Record<string, { schema: { maxLength?: number } }> };
    };
    const max = common.components.parameters['SearchText']?.schema.maxLength;
    if (max === undefined) return expect.fail('common.yaml SearchText has no maxLength');
    expect(max).toBe(200);
    expect(schema.safeParse({ searchText: 'x'.repeat(max) }).success).toBe(true);
    expect(schema.safeParse({ searchText: 'x'.repeat(max + 1) }).success).toBe(false);
  });
}
