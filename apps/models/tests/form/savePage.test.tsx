// @vitest-environment jsdom
// What the model's page does after a save (savePage.ts): the address a new model takes.
import { renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Model } from '@mish/api-client/models';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { useSavePage } from '../../src/form/savePage';
import { events, loadI18n, shellQueryClient } from '../render';

let i18n: I18n;
beforeAll(async () => void (i18n = await loadI18n()));

describe('useSavePage', () => {
  it.each([
    [true, SAME_PAGE_STATE],
    [false, null],
  ])('a new model the form stays with takes its edit address, keeping the focus: %s', (keepFocus, state) => {
    const replace = vi.fn();
    const client = shellQueryClient();
    const { result } = renderHook(
      () =>
        useSavePage({
          model: undefined,
          setModel: vi.fn(),
          dispatch: vi.fn(),
          guard: { replace, isOpen: () => true } as never,
          basePath: '/models',
          events,
          onCreated: vi.fn(),
          changedSince: () => false,
          name: 'Koule',
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          </I18nextProvider>
        ),
      },
    );
    result.current.stay({ id: 'm9' } as Model, keepFocus);
    expect(replace).toHaveBeenCalledWith('/models/m9/edit', state);
  });
});
