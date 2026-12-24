// @vitest-environment jsdom
// #679 (from #638): the first code of a group, its answer lost: the section reads the group again and says the code was
// made, not that it is uncertain whether it was, beside "valid until".
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { Group } from '@mish/api-client/courses';
import { JoinCodeSection } from '../../src/groups/JoinCodeSection';
import { loadI18n } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const code = { validFrom: null, validTo: '2027-01-20T22:59:59Z', active: true, created: '2026-12-23T10:00:00Z' };
let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/date-field');
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
}, 60_000);
afterEach(() => cleanup());

/** The group is read again only when the test lets it. */
let read = () => {};
function Section() {
  const [group, setGroup] = useState<Group>({ id: 'g1', name: 'Anatomie', version: 1, source: 'manual' });
  const onChanged = () =>
    new Promise<void>((resolve) => {
      read = () => {
        setGroup({ ...group, joinCode: code });
        resolve();
      };
    });
  return (
    <JoinCodeSection
      group={group}
      onChanged={onChanged}
      asking={false}
      onAtStake={() => undefined}
      dropRef={{ current: null }}
    />
  );
}

describe.each(['cs', 'en'])('#679: the first join code, %s', (language) => {
  it('says that the code was made when the group read again has one', async () => {
    await i18n.changeLanguage(language);
    render(
      <I18nextProvider i18n={i18n}>
        <Section />
      </I18nextProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('groups:detail.code.generate') }));
    // One message, once the group has been read: not "not known" and then "made".
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => read());
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('groups:detail.code.firstMade'));
  });
});
