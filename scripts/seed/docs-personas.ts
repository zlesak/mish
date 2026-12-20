// The docs personas (docs-data.ts DOCS_PERSONAS) as a Keycloak partial-import document: docs-personas.sh pipes it into
// kcadm.sh of the docs stack's test realm. Teachers join the realm group MISH-ucitele, the admin MISH-spravci,
// students keep the realm default (as infra/keycloak/realm-mish.json does for its own test users).
//
//   DOCS_PASSWORD=… node scripts/seed/docs-personas.ts > personas.json
//
// The password comes only from DOCS_PASSWORD and goes only to stdout (the pipe into kcadm); it is never written to a
// file of the repository.
import { DOCS_PASSWORD_ENV, DOCS_PERSONAS, type DocsRole } from './docs-data.ts';

const GROUPS: Readonly<Record<DocsRole, string[]>> = {
  teacher: ['/MISH-ucitele'],
  admin: ['/MISH-spravci'],
  student: [],
};

export interface PersonaImport {
  users: {
    username: string;
    enabled: true;
    email: string;
    emailVerified: true;
    firstName: string;
    lastName: string;
    credentials: { type: 'password'; value: string; temporary: false }[];
    realmRoles: string[];
    groups: string[];
  }[];
}

export function personaImport(password: string): PersonaImport {
  if (password.length < 8) throw new Error(`${DOCS_PASSWORD_ENV} must have at least 8 characters`);
  return {
    users: DOCS_PERSONAS.map((p) => ({
      username: p.login,
      enabled: true,
      email: `${p.login}@docs.example.com`,
      emailVerified: true,
      firstName: p.firstName,
      lastName: p.lastName,
      credentials: [{ type: 'password', value: password, temporary: false }],
      realmRoles: ['default-roles-mish'],
      groups: GROUPS[p.role],
    })),
  };
}

if (import.meta.main) {
  const password = process.env[DOCS_PASSWORD_ENV];
  if (!password) {
    console.error(`set ${DOCS_PASSWORD_ENV}`);
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify(personaImport(password))}\n`);
}
