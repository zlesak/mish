import { describe, expect, it } from 'vitest';
import { summarize } from '../audit-report.mjs';

const advisory = (module_name: string, severity: string) => ({
  module_name,
  severity,
  title: `${module_name} issue`,
  url: `https://github.com/advisories/${module_name}`,
  vulnerable_versions: '<2.0.0',
  patched_versions: '>=2.0.0',
  findings: [{ version: '1.0.0', paths: ['apps__shell>x'] }],
});
const report = (...advisories: ReturnType<typeof advisory>[]) => ({
  advisories: Object.fromEntries(advisories.map((a, i) => [String(i), a])),
  metadata: { vulnerabilities: {} },
});

describe('audit-report', () => {
  it('reports nothing for a clean audit', () => {
    expect(summarize(report())).toEqual({ count: 0, body: '' });
  });

  it('ignores low and moderate advisories', () => {
    expect(summarize(report(advisory('a', 'moderate'), advisory('b', 'low'))).count).toBe(0);
  });

  it('lists high and critical advisories with installed and patched versions', () => {
    const { count, body } = summarize(report(advisory('react-router', 'high'), advisory('zlib', 'critical')));
    expect(count).toBe(2);
    expect(body).toContain(
      '| high | `react-router` 1.0.0 | >=2.0.0 | [react-router issue](https://github.com/advisories/react-router) |',
    );
    expect(body).toContain('| critical | `zlib` 1.0.0 |');
  });

  it('rejects input that is not an audit report (pnpm or registry error)', () => {
    expect(() => summarize({ error: { code: 'ERR_PNPM_AUDIT_BAD_RESPONSE' } })).toThrow(/not a pnpm audit report/);
  });
});
