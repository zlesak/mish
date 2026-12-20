import { describe, expect, it } from 'vitest';
import { remoteNames } from '@mish/mf-config';
import { errorType, isRelease, isRouteTemplate, rumRemote, RUM_REMOTES, scrubMessage } from '../src/privacy.js';

describe('route template (FE-07: only the template, never the real path)', () => {
  it.each([
    '/',
    '/chapters',
    '/chapters/:chapterId',
    '/models/:modelId/edit',
    '/info',
    '/sign-in',
    // Round 2b: Czech URLs with hyphens stay templates (main's decision); digits stay forbidden.
    '/moje-studium',
    '/quiz-results/:resultId',
    `/${'a'.repeat(14)}-${'b'.repeat(15)}`,
  ])('accepts %s', (route) => expect(isRouteTemplate(route)).toBe(true));

  it.each([
    ['a full URL', 'https://mish.example/chapters/:id'],
    ['a query string', '/chapters?owner=jan'],
    ['a fragment', '/chapters#top'],
    ['an ObjectId', '/chapters/65f1a2b3c4d5e6f708192a3b'],
    ['a UUID', '/operations/0b9a5c2e-7d4f-4a8e-9c1b-2f3e4d5a6b7c'],
    ['a number', '/results/12345'],
    ['a long hex', '/models/deadbeefdeadbeef01'],
    ['an e-mail', '/users/jan.novak@uhk.cz'],
    ['upper case', '/Chapters'],
    ['an empty segment', '//chapters'],
    ['no leading slash', 'chapters'],
    ['too long', `/${'a'.repeat(130)}`],
    // F4 (DEVCR-V4): only static words and :params; anything slug- or id-like is not a template.
    ['a digit in a hyphenated word', '/users/jan-novak2'],
    ['an upper-case letter in a hyphenated word', '/moje-Studium'],
    ['a double hyphen', '/moje--studium'],
    ['a leading hyphen', '/-studium'],
    ['a trailing hyphen', '/studium-'],
    ['a hyphenated segment over 30 characters', `/${'a'.repeat(15)}-${'b'.repeat(15)}`],
    ['a short hex id', '/chapters/6650f1a2b3c4d'],
    ['a word with digits', '/models/model2'],
    ['a dotted segment', '/files/report.pdf'],
    ['an underscore', '/users/jan_novak'],
    ['a static segment over 30 letters', `/${'a'.repeat(31)}`],
  ])('rejects %s', (_, route) => expect(isRouteTemplate(route)).toBe(false));
});

describe('error message scrubbing (FE-07: no personal data in RUM)', () => {
  it.each([
    ['an e-mail', 'No access for jan.novak@uhk.cz', 'No access for [email]'],
    [
      'a full URL with ID and query',
      'GET https://mish.example/api/chapters/65f1a2b3c4d5e6f708192a3b?sub=abc failed',
      'GET [url] failed',
    ],
    ['a relative URL with a query', 'Failed to load /api/models?owner=jan', 'Failed to load [url]'],
    ['an ObjectId', 'Chapter 65f1a2b3c4d5e6f708192a3b not found', 'Chapter [id] not found'],
    ['a UUID (Keycloak sub)', 'user 0b9a5c2e-7d4f-4a8e-9c1b-2f3e4d5a6b7c', 'user [id]'],
    ['a JWT', 'bad token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln', 'bad token [token]'],
    ['a long number', 'row 1234567 failed', 'row [n] failed'],
    // F4 (DEVCR-V4)
    ['a non-ASCII e-mail', 'mail jiří.novák@příklad.cz now', 'mail [email] now'],
    ['an e-mail with a non-ASCII domain', 'jan@příklad.cz', '[email]'],
    ['a URL-encoded e-mail', 'jan%40example.com failed', '[email] failed'],
    ['a grouped phone number', 'call +420 777 123 456 now', 'call [phone] now'],
    ['a phone number with dashes', 'tel. 777-123-456', 'tel. [phone]'],
    ['a relative path without a query', 'GET /users/jan-novak/results failed', 'GET [path] failed'],
    ['a bearer token', 'header Bearer abc.def opaque', 'header Bearer [token] opaque'],
    // Round 3 (best effort)
    ['an IPv4 address', 'connect 192.168.10.20 refused', 'connect [ip] refused'],
    ['a token= pair', 'missing token=aaaabbbbcccc in state', 'missing token=[redacted] in state'],
    ['an access_token= pair', 'got access_token=xyzXYZ&state=1', 'got access_token=[redacted]'],
    ['a code= pair', 'oauth code=AbC_dEf-123 rejected', 'oauth code=[redacted] rejected'],
    ['a Windows path', 'cannot open C:\\Users\\jnovak\\Documents\\x.glb now', 'cannot open [path] now'],
  ])('replaces %s', (_, input, output) => expect(scrubMessage(input)).toBe(output));

  it('keeps an ordinary message, collapses whitespace and cuts it to 200 characters', () => {
    expect(scrubMessage("Cannot read properties of undefined (reading 'x')")).toBe(
      "Cannot read properties of undefined (reading 'x')",
    );
    expect(scrubMessage(`a\n\n  b ${'x'.repeat(300)}`)).toHaveLength(200);
    expect(scrubMessage('a\n\n  b')).toBe('a b');
  });
});

describe('closed formats for the other logged fields (F4, DEVCR-V4)', () => {
  it.each(['TypeError', 'ChunkLoadError', 'Error', 'NonError', 'DOMException', 'AbortError'])(
    'keeps the error class %s',
    (name) => expect(errorType(name)).toBe(name),
  );

  it.each([
    ['a dotted name', 'jan.novak.example.cz'],
    ['a leading underscore', '_3f2a9c1e4b5d6e7f8a9b0c1d2e3f4a5b'],
    ['a hex id starting with a letter', 'a3f2a9c1e4b5d6e7f8a9b0c1d2e3f4a5b'],
    ['a digit run', 'Error1234567'],
    ['spaces', 'jan novak'],
    ['a dollar sign', '$Error'],
    ['more than 40 characters', `E${'a'.repeat(40)}`],
  ])('turns %s into Other', (_, name) => expect(errorType(name)).toBe('Other'));

  it.each(['1.4.0', '0.0.0', '2.0.0-rc.1', '1.0.0-beta.2', '2026.11.28-1a2b3c4', '2026.11.28-1a2b3c4-dirty.181530'])(
    'accepts the release %s',
    (release) => expect(isRelease(release)).toBe(true),
  );

  it.each(['1.0.0-jan.novak', '1.0', 'v1.0.0', '1.0.0-dev', '2026.11.28-1A2B3C4', '2026.11.28-jannova', '1.0.0+build'])(
    'rejects the release %s',
    (release) => expect(isRelease(release)).toBe(false),
  );
});

describe('remote names are a closed set (round 3)', () => {
  it('RUM_REMOTES is the shell plus exactly the Module Federation remotes of tools/mf-config', () => {
    expect([...RUM_REMOTES].sort()).toEqual(['shell', ...remoteNames].sort());
  });

  it.each(['shell', 'models', 'chapters', 'quizzes', 'courses'])('keeps %s', (name) =>
    expect(rumRemote(name)).toBe(name),
  );

  it.each(['jan-novak-1985', 'Models', 'assessment', '', 'other'])('turns %s into Other', (name) =>
    expect(rumRemote(name)).toBe('Other'),
  );
});
