// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { I18nextProvider } from '@mish/i18n';
import { MemoryRouter } from 'react-router';
import { SaveNotices } from '../../src/editor/SaveNotices';
import { loadI18n } from '../render';

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('#875: a notice whose text scrolls in it can be reached by the keyboard again, another one is not in the order', () => {
  // jsdom has no layout: the sizes are said, the report is sent by hand.
  const reports: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(report: () => void) {
        reports.push(report);
      }
      observe() {}
      disconnect() {}
    },
  );
  const blockedRef = { current: null as HTMLDivElement | null };
  render(
    <I18nextProvider i18n={i18n}>
      <SaveNotices
        editing={false}
        publishFailure={undefined}
        blocked
        picturesLost={0}
        findings={[{ id: 'n', severity: 'error', text: 'Kapitola nemá název.' }]}
        failure={null}
        publishFailedRef={{ current: null }}
        blockedRef={blockedRef}
      />
    </I18nextProvider>,
  );
  const box = blockedRef.current!;
  expect(box.textContent).toContain('Kapitola nemá název.');
  expect(box.tabIndex).toBe(-1);
  Object.defineProperties(box, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } });
  act(() => reports.forEach((report) => report()));
  expect(box.tabIndex).toBe(0);
  expect(screen.getByRole('alert')).toBeTruthy();
});

it('CH-075: a publish refused for unpublished models names each one and leads to it', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <SaveNotices
          editing
          publishFailure={{
            problem: 'Model není publikovaný.',
            models: [
              { id: 'm1', name: 'Lebka' },
              { id: 'm2', name: null },
            ],
          }}
          blocked={false}
          picturesLost={0}
          findings={[]}
          failure={null}
          publishFailedRef={{ current: null }}
          blockedRef={{ current: null }}
        />
      </MemoryRouter>
    </I18nextProvider>,
  );
  expect(screen.getByRole('link', { name: 'Lebka' }).getAttribute('href')).toBe('/models/m1');
  expect(screen.getByRole('link', { name: i18n.t('chapters:editor.models.unknown') }).getAttribute('href')).toBe(
    '/models/m2',
  );
});
