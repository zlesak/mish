// Static checks of the optional monitoring stack (infra/monitoring, #1133), read as text, so they run in `turbo test`
// without Docker. Runbook: docs/runbooks/monitoring.md.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const dir = path.join(root, 'infra/monitoring');
const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');

interface Service {
  image?: string;
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  privileged?: boolean;
  security_opt?: string[];
  mem_limit?: string;
  ports?: string[];
  volumes?: string[];
  environment?: Record<string, string>;
}
const composeFiles = readdirSync(dir).filter((f) => /^(compose|collector).*\.yaml$/.test(f));
const services = composeFiles.flatMap((file) =>
  Object.entries((parse(read(file), { merge: true }) as { services?: Record<string, Service> }).services ?? {}).map(
    ([name, service]) => ({ file, name, service }),
  ),
);
const defined = services.filter((s) => s.service.image !== undefined);

const files = (sub: string): string[] =>
  readdirSync(path.join(dir, sub), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(sub, e.name)) : [path.join(sub, e.name)],
  );

interface Rule {
  uid: string;
  for: string;
  annotations: Record<string, string>;
  data: { datasourceUid: string; model: { expr?: string } }[];
}
const rules = (
  parse(read('grafana/provisioning/alerting/rules.yaml')) as { groups: { rules: Rule[] }[] }
).groups.flatMap((g) => g.rules);
const runbook = readFileSync(path.join(root, 'docs/runbooks/monitoring.md'), 'utf8');

describe('monitoring compose files', () => {
  it('use only the four images, pinned by version and digest', () => {
    const refs = [...new Set(defined.map((s) => s.service.image!))].sort();
    expect(refs.map((r) => r.split('@')[0])).toEqual([
      'grafana/alloy:v1.23.0',
      'grafana/grafana:13.4.1',
      'grafana/loki:3.6.24',
      'prom/prometheus:v3.17.0',
    ]);
    for (const ref of refs) expect(ref).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it.each(defined)('$file $name: hardened and limited in memory', ({ service }) => {
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(['ALL']);
    expect(service.cap_add).toBeUndefined();
    expect(service.privileged).toBeUndefined();
    expect(service.security_opt).toContain('no-new-privileges:true');
    expect(service.mem_limit).toBeDefined();
  });

  it('only the collector runs as uid 0 (it has to list the log directory)', () => {
    const rootUsers = defined.filter((s) => /^(0|root)(:|$)/.test(s.service.user ?? ''));
    expect(rootUsers.map((s) => `${s.file} ${s.name}`)).toEqual(['collector.yaml alloy']);
  });

  it('never mounts the docker socket or the host root, and mounts host paths read-only', () => {
    for (const { name, service } of services)
      for (const volume of service.volumes ?? []) {
        expect(volume, name).not.toMatch(/docker\.sock|^\/:|^\/var\/run:|^\/run:/);
        if (/^(\/|\.|\$)/.test(volume)) expect(volume, name).toMatch(/:ro$/);
      }
  });

  it('publish only Grafana, on 127.0.0.1 by default; the second-machine override only the mTLS receivers', () => {
    const published = services.filter((s) => s.service.ports !== undefined).map((s) => `${s.file} ${s.name}`);
    expect(published.sort()).toEqual(['compose.remote.yaml ingest', 'compose.yaml grafana']);
    expect(services.find((s) => s.name === 'grafana')!.service.ports).toEqual([
      '${MONITORING_GRAFANA_BIND:-127.0.0.1}:${MONITORING_GRAFANA_PORT:-3000}:3000',
    ]);
    const ingest = read('alloy/ingest.alloy');
    expect(ingest.match(/client_auth_type\s*=\s*"RequireAndVerifyClientCert"/g)).toHaveLength(2);
  });

  it('Grafana has no default password and nothing anonymous or phoning home', () => {
    const env = services.find((s) => s.name === 'grafana')!.service.environment!;
    expect(env['GF_SECURITY_ADMIN_PASSWORD']).toMatch(/^\$\{MONITORING_GRAFANA_ADMIN_PASSWORD:\?/);
    for (const key of [
      'GF_AUTH_ANONYMOUS_ENABLED',
      'GF_USERS_ALLOW_SIGN_UP',
      'GF_ANALYTICS_REPORTING_ENABLED',
      'GF_ANALYTICS_CHECK_FOR_UPDATES',
      'GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES',
    ])
      expect(env[key], key).toBe('false');
    expect(env['GF_PLUGINS_PREINSTALL_DISABLED']).toBe('true');
    expect(parse(read('loki/loki.yaml')).analytics.reporting_enabled).toBe(false);
    expect(read('collector.yaml')).toContain('--disable-reporting');
  });
});

describe('monitoring configuration files', () => {
  it('every YAML and JSON file parses', () => {
    for (const file of files('.').filter((f) => /\.(ya?ml|json)$/.test(f)))
      expect(
        () => (file.endsWith('.json') ? JSON.parse(read(file)) : parse(read(file), { merge: true })),
        file,
      ).not.toThrow();
  });

  it('log labels are only service, dataset and level', () => {
    const alloy = read('alloy/collector.alloy');
    const labels = [...alloy.matchAll(/stage\.(?:static_labels|labels)\s*\{\s*values\s*=\s*\{([^}]*)\}/g)].flatMap(
      (m) => [...m[1]!.matchAll(/(\w+)\s*=/g)].map((k) => k[1]),
    );
    expect(labels.length).toBeGreaterThan(0);
    expect([...new Set(labels)].sort()).toEqual(['dataset', 'level', 'service']);
    // Whatever else a source adds (the file name) is cut before the line leaves.
    expect(alloy).toMatch(/stage\.label_keep\s*\{\s*values\s*=\s*\["dataset", "level", "service"\]/);
    const forbidden = /\{[^}]*\b(user_id|user\.id|trace_id|url_path|path|filename)\s*(=|!=|=~)/;
    for (const rule of rules) for (const d of rule.data) expect(d.model.expr ?? '').not.toMatch(forbidden);
  });

  it('contact points carry their address from the environment', () => {
    for (const [file, key, variable] of [
      ['webhook', 'url', '$MONITORING_ALERT_WEBHOOK_URL'],
      ['email', 'addresses', '$MONITORING_ALERT_EMAIL'],
    ] as const) {
      const doc = parse(read(`grafana/contact-points/${file}.yaml`)) as {
        contactPoints: { receivers: { settings: Record<string, string> }[] }[];
      };
      expect(doc.contactPoints[0]!.receivers[0]!.settings, file).toEqual({ [key]: variable });
    }
  });

  it('every variable in the rules is filled in by the start script and set by compose', () => {
    // Grafana leaves `$X` in a query as it is, so the start script has to replace each one.
    const used = new Set(read('grafana/provisioning/alerting/rules.yaml').match(/\$MONITORING_[A-Z_]+/g));
    const start = read('grafana/start.sh');
    const env = services.find((s) => s.name === 'grafana')!.service.environment!;
    const names = [...used].map((v) => v.slice(1));
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) {
      expect(start, name).toMatch(new RegExp(`\\b${name}\\b`));
      expect(Object.keys(env), name).toContain(name);
    }
    // A name that begins another one must come after it in the script's list.
    for (const name of names)
      for (const longer of names.filter((n) => n !== name && n.startsWith(name)))
        expect(start.indexOf(longer), `${longer} before ${name}`).toBeLessThan(start.search(new RegExp(`${name}\\b`)));
  });

  it('dashboards: four, from files, with unique uids', () => {
    const dashboards = files('grafana/dashboards').map(
      (f) => JSON.parse(read(f)) as { uid: string; panels: unknown[] },
    );
    expect(dashboards.map((d) => d.uid).sort()).toEqual(['mish-audit', 'mish-errors', 'mish-overview', 'mish-rum']);
    for (const d of dashboards) expect(d.panels.length).toBeGreaterThan(0);
  });

  it('every alert has a duration, a runbook paragraph and a text without line contents', () => {
    expect(rules.length).toBeGreaterThanOrEqual(8);
    expect(new Set(rules.map((r) => r.uid)).size).toBe(rules.length);
    for (const rule of rules) {
      expect(rule.for, rule.uid).toMatch(/^\$\{?MONITORING_|^\d+[smh]$/);
      const url = rule.annotations['runbook_url']!;
      expect(url, rule.uid).toMatch(/docs\/runbooks\/monitoring\.md#[a-z-]+$/);
      expect(runbook, rule.uid).toContain(`<a id="${url.split('#')[1]}"></a>`);
      // Alert texts leave the system (e-mail, webhook): no values of log fields in them.
      expect(Object.values(rule.annotations).join(' '), rule.uid).not.toMatch(/\{\{|\$labels|\$values/);
    }
  });
});
