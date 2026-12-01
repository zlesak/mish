// Static checks of the test realm export (infra/keycloak/realm-mish.json), read as JSON, no Keycloak needed.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface Client {
  clientId: string;
  publicClient?: boolean;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
}
interface Realm {
  clients: Client[];
  clientScopeMappings?: Record<string, { client: string; roles: string[] }[]>;
}

const realm = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../infra/keycloak/realm-mish.json'), 'utf8'),
) as Realm;
const client = (id: string) => realm.clients.find((c) => c.clientId === id);

// DEVCR-V5 MAJOR 4 (W13, main's decision): "Spravovat účet" (#62) opens Keycloak's account console. With the default
// webOrigins [] its login-status iframe gets 403 and the console reloads endlessly; "+" = the origins of its own
// redirect URIs, which is what Keycloak means that client to have. Nothing else changes.
describe('realm: account console (#62 "Spravovat účet")', () => {
  it('the built-in account-console client allows its own origin (webOrigins "+")', () => {
    expect(client('account-console')?.webOrigins).toEqual(['+']);
  });

  it("keeps Keycloak's defaults for the client: public, PKCE, only the console's own redirect", () => {
    const console = client('account-console')!;
    expect(console.publicClient).toBe(true);
    expect(console.redirectUris).toEqual(['/realms/mish/account/*']);
    expect(console.attributes?.['pkce.code.challenge.method']).toBe('S256');
    // Declaring the client replaces Keycloak's default one, scope mappings included: the console must still be able
    // to read and manage the account.
    expect(realm.clientScopeMappings?.['account']).toEqual([
      { client: 'account-console', roles: ['manage-account', 'view-groups'] },
    ]);
  });

  it('no other client changes its web origins', () => {
    expect(Object.fromEntries(realm.clients.map((c) => [c.clientId, c.webOrigins]))).toEqual({
      'mish-spa': ['+'],
      'mish-api': [],
      'mish-e2e': [],
      account: [],
      'account-console': ['+'],
    });
  });

  // Keycloak creates its account / account-console pair only when the realm declares neither; declaring the console
  // alone fails the import (duplicate client). So the account client is declared too, with the roles the realm's
  // default role and the console's scope mapping refer to.
  it('declares the account client with every role the realm refers to', () => {
    expect(client('account')?.redirectUris).toEqual(['/realms/mish/account/*']);
    const roles = (realm as unknown as { roles: { client: Record<string, { name: string }[]> } }).roles.client[
      'account'
    ]!.map((r) => r.name);
    for (const name of ['view-profile', 'manage-account', 'manage-account-links', 'view-groups'])
      expect(roles).toContain(name);
  });
});

// Test users (docs/runbooks/local-stack.md): one per role combination the matrix distinguishes. dana (M2-1) is the
// second teacher, so D1 ("foreign content only for the owner and the admin") is testable teacher against teacher; she
// gets teacher through the group, like alice, and no admin (D2). erik (V11-7, ADR 0007 R68) is the second student,
// in no group of the realm and in no MISH group, so "a group sees the chapter, another student does not" is testable.
describe('realm: test users', () => {
  const users = (realm as unknown as { users: { username: string; enabled: boolean; groups: string[] }[] }).users;
  const groupsOf = (name: string) => users.find((u) => u.username === name)?.groups;

  it('has exactly alice, bart, carol, dana and erik', () => {
    expect(users.map((u) => u.username).sort()).toEqual(['alice', 'bart', 'carol', 'dana', 'erik']);
    expect(users.every((u) => u.enabled)).toBe(true);
  });

  it('dana is a teacher like alice (group MISH-ucitele), not an admin', () => {
    expect(groupsOf('dana')).toEqual(['/MISH-ucitele']);
    expect(groupsOf('alice')).toEqual(['/MISH-ucitele']);
  });

  it('bart is only a student and carol only an admin (D2)', () => {
    expect(groupsOf('bart')).toEqual([]);
    expect(groupsOf('carol')).toEqual(['/MISH-spravci']);
  });

  it('erik is only a student, like bart: no realm group, only the default roles (R68)', () => {
    expect(groupsOf('erik')).toEqual([]);
    const erik = (realm as unknown as { users: { username: string; realmRoles: string[] }[] }).users.find(
      (u) => u.username === 'erik',
    );
    expect(erik?.realmRoles).toEqual(['default-roles-mish']);
  });
});
