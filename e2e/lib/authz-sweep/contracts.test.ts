import { describe, expect, it } from 'vitest';
import { crossCheck, loadContracts, loadMatrix, parseContracts, parseMatrix } from './contracts';
import { missingRows } from './matrix';

describe('the sources of the authorization sweep', () => {
  const matrix = loadMatrix();
  const operations = loadContracts();

  it('reads every operation of docs/api and agrees with the matrix', () => {
    expect(operations.length).toBeGreaterThan(90);
    expect(new Set(operations.map((o) => o.operationId)).size).toBe(operations.length);
    expect(crossCheck(matrix, operations)).toEqual([]);
  });

  // method (405) and media-type (415) come right after authenticate (#368). The sweep sends every operation with its
  // contract method and body type, so neither step decides a cell; the oracle walks the steps after them.
  it('keeps the checkOrder the oracle evaluates', () => {
    expect(matrix.checkOrder.map((s) => s.step)).toEqual([
      'authenticate',
      'method',
      'media-type',
      'role',
      'load',
      'condition',
      'validate',
      'write',
    ]);
  });

  it('every JSON request body has a required field, so the probe body {} is refused by validation', () => {
    const empty = operations.filter((o) => o.body?.contentType === 'application/json' && o.body.required.length === 0);
    expect(empty.map((o) => o.operationId)).toEqual([]);
  });

  it('every multipart request body requires its file part (the probe sends a form without it)', () => {
    const forms = operations.filter((o) => o.body?.contentType === 'multipart/form-data');
    expect(forms.length).toBeGreaterThan(0);
    for (const o of forms) expect(o.body!.required, o.operationId).toContain('file');
  });

  it('a contract operation without a row of the sweep is reported', () => {
    const extra = parseContracts({
      'x.yaml': [
        'paths:',
        '  /things/{thingId}:',
        '    get:',
        '      operationId: getThing',
        '      x-mish-roles: []',
        '      x-mish-permission: [thing.read]',
      ].join('\n'),
    });
    expect(missingRows([...operations, ...extra]).withoutRow).toEqual(['getThing']);
    expect(missingRows(operations)).toEqual({ withoutRow: [], stale: [] });
  });

  it('parses cells, denyAs and public operations', () => {
    const m = parseMatrix(
      [
        'conditions: { owner: { description: x } }',
        'checkOrder: [{ step: authenticate, onFail: 401 }]',
        'public: { ping: { method: GET, path: /ping } }',
        'objects:',
        '  thing:',
        '    actions:',
        '      read:',
        '        operations: [getThing]',
        '        cells:',
        '          student: { effect: deny, denyAs: 404 }',
        '          teacher: { effect: allow, when: [owner] }',
      ].join('\n'),
    );
    expect(m.actions.get('thing.read')?.cells).toEqual({
      student: { effect: 'deny', when: [], denyAs: 404 },
      teacher: { effect: 'allow', when: ['owner'] },
    });
    expect([...m.publicOperations]).toEqual(['ping']);
  });
});
