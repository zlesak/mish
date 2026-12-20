import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { AuditLog, isAudited } from '../../src/audit/audit';
import { captureLogger } from '../../src/testing';
import { correlationId, requestContext } from '../../src/logging/context';
import { requestContextMiddleware } from '../../src/logging/http';

describe('correlation id (AUD-006)', () => {
  it('takes X-Request-Id when it is ≤ 64 chars of A–Z a–z 0–9 . _ -', () => {
    expect(correlationId('abc-123')).toBe('abc-123');
    expect(correlationId('a'.repeat(64))).toBe('a'.repeat(64));
  });

  it.each([['a b'], ['a'.repeat(65)], ['x\ny'], ['<script>'], [''], [undefined]])(
    'replaces %j by a new UUID',
    (value) => {
      expect(correlationId(value)).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});

describe('ECS logger', () => {
  it('writes one ECS JSON object per line with trace.id and user.id from the request context (AUD-007)', () => {
    const { logger, lines } = captureLogger();
    requestContext.run({ traceId: 'trace-1', userId: 'bart-sub' }, () => logger.info({ 'event.action': 'x' }, 'hello'));
    const [line] = lines();
    expect(line).toMatchObject({
      'log.level': 'info',
      message: 'hello',
      'ecs.version': '8.11.0',
      'service.name': 'mish-api',
      'trace.id': 'trace-1',
      'user.id': 'bart-sub',
    });
    expect(Date.parse(String(line?.['@timestamp']))).not.toBeNaN();
  });

  it('serialises errors as ECS error fields', () => {
    const { logger, lines } = captureLogger();
    logger.error({ error: new TypeError('boom') }, 'failed');
    expect(lines()[0]?.['error']).toMatchObject({ type: 'TypeError', message: 'boom' });
  });
});

describe('audit stream mish.audit (R9, AUD-003)', () => {
  it('writes event.dataset mish.audit with lower-case action, outcome, user.id, trace.id and the reason', () => {
    const { logger, lines } = captureLogger();
    requestContext.run({ traceId: 'trace-2', userId: 'bart-sub' }, () =>
      new AuditLog(logger).record({
        action: 'DELETE',
        outcome: 'denied',
        entity: { type: 'chapter', id: 'c1' },
        reason: 'NOT_PERMITTED',
      }),
    );
    expect(lines()[0]).toMatchObject({
      'event.dataset': 'mish.audit',
      'event.action': 'delete',
      'event.outcome': 'denied',
      'user.id': 'bart-sub',
      'trace.id': 'trace-2',
      'mish.entity.type': 'chapter',
      'mish.entity.id': 'c1',
      'mish.reason': 'NOT_PERMITTED',
    });
  });

  it('R31: a rejected upload carries the file hash and the antivirus signature, never the content', () => {
    const { logger, lines } = captureLogger();
    new AuditLog(logger).record({
      action: 'virus-scan',
      outcome: 'failure',
      userId: 'alice-sub',
      entity: { type: 'model-upload', id: 'u1' },
      reason: 'MALWARE_DETECTED',
      file: { sha256: 'ab'.repeat(32), size: 68 },
      signature: 'Eicar-Signature',
    });
    expect(lines()[0]).toMatchObject({
      'event.action': 'virus-scan',
      'file.hash.sha256': 'ab'.repeat(32),
      'file.size': 68,
      'mish.malware.signature': 'Eicar-Signature',
    });
  });

  it('AUD-010: an export carries its period, filter and record count as typed fields, nothing else', () => {
    const { logger, lines } = captureLogger();
    new AuditLog(logger).record({
      action: 'analytics.export',
      outcome: 'success',
      userId: 'carol-sub',
      entity: { type: 'learning-export', id: 'op-1' },
      scope: {
        from: '2026-09-01T00:00:00.000Z',
        to: '2026-12-31T00:00:00.000Z',
        filter: { type: 'quiz', id: 'qz1' },
        count: 42,
      },
    });
    expect(lines()[0]).toMatchObject({
      'event.action': 'analytics.export',
      'user.id': 'carol-sub',
      'mish.scope.from': '2026-09-01T00:00:00.000Z',
      'mish.scope.to': '2026-12-31T00:00:00.000Z',
      'mish.scope.filter.type': 'quiz',
      'mish.scope.filter.id': 'qz1',
      'mish.scope.count': 42,
    });
    new AuditLog(logger).record({
      action: 'analytics.export',
      outcome: 'success',
      scope: { from: '2026-09-01T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' },
    });
    expect(Object.keys(lines()[1] ?? {}).filter((k) => k.startsWith('mish.scope.'))).toEqual([
      'mish.scope.from',
      'mish.scope.to',
    ]);
  });

  it('AUD-012: a change of a chapter’s collaborators carries the collaborator and the old and new right, typed', () => {
    const { logger, lines } = captureLogger();
    new AuditLog(logger).record({
      action: 'chapter.collaborators',
      outcome: 'success',
      userId: 'dana-sub',
      entity: { type: 'chapter', id: 'ch-d', name: 'D' },
      collaborator: { userId: 'alice-sub', from: null, to: 'share' },
    });
    expect(lines()[0]).toMatchObject({
      'event.action': 'chapter.collaborators',
      'user.id': 'dana-sub',
      'mish.entity.id': 'ch-d',
      'mish.collaborator.id': 'alice-sub',
      'mish.collaborator.from': null,
      'mish.collaborator.to': 'share',
    });
  });

  it.each(['silent', 'error', 'warn'])('audit records are written even with LOG_LEVEL=%s (W4-2)', (level) => {
    const { logger, lines } = captureLogger(level);
    const audit = new AuditLog(logger);
    logger.info('diagnostic line that this level drops');
    audit.record({ action: 'delete', outcome: 'denied', userId: 'bart-sub' });
    audit.record({ action: 'update', outcome: 'failure', userId: 'bart-sub' });
    expect(lines().map((l) => [l['event.dataset'], l['event.outcome']])).toEqual([
      ['mish.audit', 'denied'],
      ['mish.audit', 'failure'],
    ]);
  });

  it('AUD-009 / R8: a successful download is not audited, a denied or failed one is', () => {
    expect(isAudited({ action: 'download', outcome: 'success' })).toBe(false);
    expect(isAudited({ action: 'download', outcome: 'denied' })).toBe(true);
    expect(isAudited({ action: 'download', outcome: 'failure' })).toBe(true);
    expect(isAudited({ action: 'delete', outcome: 'success' })).toBe(true);
    const { logger, lines } = captureLogger();
    const audit = new AuditLog(logger);
    audit.record({ action: 'download', outcome: 'success', entity: { type: 'model', id: 'm1' } });
    audit.record({ action: 'download', outcome: 'denied', entity: { type: 'model', id: 'm1' } });
    expect(lines().map((l) => l['event.outcome'])).toEqual(['denied']);
  });
});

describe('access log line', () => {
  it('logs the full path without the query string, method, status and duration; never headers or body', () => {
    const { logger, lines } = captureLogger('debug');
    const res = Object.assign(new EventEmitter(), { statusCode: 200, setHeader: () => undefined });
    const req = {
      headers: { 'x-request-id': 'r-1', authorization: 'Bearer SECRET' },
      method: 'GET',
      originalUrl: '/api/chapters?search=PERSONAL',
      path: '/chapters',
      body: { text: 'BODY' },
    };
    requestContextMiddleware(logger)(req as never, res as never, () => undefined);
    res.emit('finish');
    const line = lines()[0];
    expect(line).toMatchObject({
      'trace.id': 'r-1',
      'url.path': '/api/chapters',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'log.level': 'info',
    });
    expect(JSON.stringify(line)).not.toMatch(/SECRET|PERSONAL|BODY/);
  });
});
