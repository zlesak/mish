// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '@mish/api-client';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { useProblemText } from '../../src/common/problem';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['models'] });
});
const wrapper = ({ children }: { children: ReactNode }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;

describe('useProblemText', () => {
  it('the error of a failed operation (a plain Problem from SSE) gets its own catalogue text, with params', () => {
    const { result } = renderHook(() => useProblemText(), { wrapper });
    const text = result.current({ code: 'MALWARE_DETECTED', status: 422, params: { fileName: 'x.jpg' } });
    expect(text).toContain('x.jpg');
    expect(text).toBe(i18n.t('errors:MALWARE_DETECTED', { hasParams: 'yes', fileName: 'x.jpg' }));
  });

  it('an ApiError by its code; anything else the generic text', () => {
    const { result } = renderHook(() => useProblemText(), { wrapper });
    const apiError = new ApiError({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT' });
    expect(result.current(apiError)).toBe(i18n.t('errors:VERSION_CONFLICT', { hasParams: 'no' }));
    // #716: a request without an answer is the connection, not a fault of the server.
    const lost = Object.assign(new TypeError('Failed to fetch'), { network: true });
    expect(result.current(lost)).toBe(i18n.t('common:noConnection'));
    expect(result.current(new Error('a bug'))).toBe(i18n.t('errors:INTERNAL_ERROR', { hasParams: 'no' }));
  });
});
