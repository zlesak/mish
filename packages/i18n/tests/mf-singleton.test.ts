// MF-01: @mish/i18n must be one instance on the page, otherwise a remote's useTranslation would not see the shell's
// language and loaded namespaces. tools/guards checks every app declares the singletons; this checks we are one.
import { singletons } from '@mish/mf-config';
import { describe, expect, it } from 'vitest';

describe('@mish/i18n as a Module Federation singleton', () => {
  it('is in the shared singletons of tools/mf-config', () => {
    expect(singletons['@mish/i18n']).toBe('@mish/i18n');
  });
});
