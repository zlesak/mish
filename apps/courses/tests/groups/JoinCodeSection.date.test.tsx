// @vitest-environment jsdom
// #1070: a date begun and not finished stops the request of a join code.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { JoinCodeSection } from '../../src/groups/JoinCodeSection';
import { loadI18n } from '../render';

const fetchSpy = vi.fn();
let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  await import('@mish/ui/date-field');
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(cleanup);

describe.each(['cs', 'en'])('a date of the join code begun and not finished, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });

  it.each(['from', 'to'])('in "%s": nothing is sent, the field says so and takes the keyboard', async (day) => {
    render(
      <I18nextProvider i18n={i18n}>
        <JoinCodeSection
          group={{ id: 'g1', name: 'Anatomie', version: 1, source: 'manual' }}
          onChanged={async () => undefined}
          asking={false}
          onAtStake={() => undefined}
          dropRef={{ current: null }}
        />
      </I18nextProvider>,
    );
    const field = await screen.findByLabelText(i18n.t(`groups:detail.code.${day}`), { exact: false });
    Object.defineProperty(field, 'validity', { configurable: true, get: () => ({ badInput: true }) });
    await userEvent.click(screen.getByRole('button', { name: i18n.t('groups:detail.code.generate') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:date.unfinished'));
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Chromium takes a year typed halfway as a whole date ("202" is the year 0202).
  it.each(['from', 'to'])('a year not typed to the end in "%s" is the same', async (day) => {
    render(
      <I18nextProvider i18n={i18n}>
        <JoinCodeSection
          group={{ id: 'g1', name: 'Anatomie', version: 1, source: 'manual' }}
          onChanged={async () => undefined}
          asking={false}
          onAtStake={() => undefined}
          dropRef={{ current: null }}
        />
      </I18nextProvider>,
    );
    const field = await screen.findByLabelText(i18n.t(`groups:detail.code.${day}`), { exact: false });
    await userEvent.clear(field);
    await userEvent.type(field, '0202-03-05');
    await userEvent.click(screen.getByRole('button', { name: i18n.t('groups:detail.code.generate') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:date.unfinished'));
    expect(document.activeElement).toBe(field);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
