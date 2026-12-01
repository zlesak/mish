// The users of the k6 load test as a Keycloak partial-import document (perf/k6/create-users.sh pipes it into kcadm.sh).
//
//   node perf/k6/users.ts --count 300 [--password password] > users.json
//
// Test-realm only (the staging-like and dev stacks import it, docs/runbooks/local-stack.md): low-entropy names
// `k6-student-001`.., the same password as the realm's own test users, no roles beyond the realm default (a student).
import { parseArgs } from 'node:util';
import { studentName } from './lib/plan.js';

export interface PartialImportUser {
  username: string;
  enabled: true;
  email: string;
  emailVerified: true;
  firstName: string;
  lastName: string;
  credentials: { type: 'password'; value: string; temporary: false }[];
  realmRoles: string[];
}

export function buildUsers(count: number, password: string): { users: PartialImportUser[] } {
  if (!Number.isInteger(count) || count < 1 || count > 2000) throw new Error(`count must be 1..2000, got ${count}`);
  return {
    users: Array.from({ length: count }, (_, i) => {
      const username = studentName(i);
      return {
        username,
        enabled: true,
        email: `${username}@example.com`,
        emailVerified: true,
        firstName: 'K6',
        lastName: `Student ${String(i + 1).padStart(3, '0')}`,
        credentials: [{ type: 'password', value: password, temporary: false }],
        realmRoles: ['default-roles-mish'],
      };
    }),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      count: { type: 'string', default: '300' },
      password: { type: 'string', default: process.env['K6_PASSWORD'] ?? 'password' },
    },
  });
  process.stdout.write(`${JSON.stringify(buildUsers(Number(values.count), values.password))}\n`);
}
