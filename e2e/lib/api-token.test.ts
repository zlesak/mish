import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { keptToken, keyIdOf } from './api';

const jwt = (exp: number) =>
  `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.x`;
const kept = (token: unknown) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'token-')), 't.json');
  writeFileSync(file, JSON.stringify({ token }));
  return file;
};

describe('the kept API token of a test user (no racing password grants, Keycloak brute-force count)', () => {
  const now = 1_000_000;

  it('is reused while it has more than a minute left', () => {
    expect(keptToken(kept(jwt(now + 120)), now)).toBe(jwt(now + 120));
  });

  it('is not reused when it is about to expire, is expired, or is not a token', () => {
    expect(keptToken(kept(jwt(now + 30)), now)).toBeNull();
    expect(keptToken(kept(jwt(now - 10)), now)).toBeNull();
    expect(keptToken(kept('not-a-jwt'), now)).toBeNull();
    expect(keptToken(kept(undefined), now)).toBeNull();
    expect(keptToken(path.join(tmpdir(), 'no-such-token-file.json'), now)).toBeNull();
  });
});

describe('which stack signed a kept token', () => {
  const withKid = (kid: unknown) =>
    `${Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url')}.${Buffer.from('{}').toString('base64url')}.x`;

  it('reads the key id of the header, so a token of a recreated stack (new keys) can be told from one of this stack', () => {
    expect(keyIdOf(withKid('abc'))).toBe('abc');
    expect(keyIdOf(withKid(undefined))).toBeNull();
    expect(keyIdOf('not-a-jwt')).toBeNull();
  });
});
