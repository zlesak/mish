// @vitest-environment jsdom
// PV-7 round 2 (DEVCR-PV-7 MAJOR-1, MINOR-1, MINOR-2): the impact dialog alone, with a fake re-check. Targets are
// per texture (MOD-031), the newest re-check answer wins over a late success or failure, and a mapped area keeps its
// row and select after the re-check.
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import type { ModelImpact } from '@mish/api-client/models';
import { loadI18n } from '../render';
import { ImpactDialog } from '../../src/form/ImpactDialog';

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  configure({ asyncUtilTimeout: 20_000 });
  await import('@mish/ui/dialog');
}, 60_000);
afterEach(() => cleanup());

const NOTHING: ModelImpact = { quizzes: [], chapters: [], relinked: [], removed: [], added: [] };
const model = {
  mainTexture: null,
  otherTextures: [
    { id: 't-a', name: 'A', textureFileId: 'x', areas: [{ areaId: 'a-1', color: '#ff0000', name: 'Lalok' }] },
    { id: 't-b', name: 'B', textureFileId: 'y', areas: [{ areaId: 'b-1', color: '#ff0000', name: 'Biceps' }] },
  ],
} as never;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PV-7 round 2: ImpactDialog', () => {
  it('MAJOR-1: two textures with a new area of the same colour: each removed area can take its own texture target', async () => {
    const base: ModelImpact = {
      ...NOTHING,
      removed: [
        { textureId: 't-a', areaId: 'a-1', name: 'Lalok' },
        { textureId: 't-b', areaId: 'b-1', name: 'Biceps' },
      ],
      added: [
        { textureId: 't-a', color: '#ffffff', name: 'Přední lalok' },
        { textureId: 't-b', color: '#ffffff', name: 'Dvojhlavý sval' },
      ],
    };
    const recheck = vi.fn(async () => NOTHING);
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <ImpactDialog
          pending={{ publish: false, impact: base, promotes: false }}
          model={model}
          recheck={recheck}
          onBack={() => undefined}
          onSave={onSave}
        />
      </I18nextProvider>,
    );
    const dialog = await screen.findByRole('alertdialog');
    const [a, b] = within(dialog).getAllByRole('combobox') as HTMLSelectElement[];
    await user.selectOptions(a!, '#ffffff');
    const optionB = [...b!.options].find((o) => o.value === '#ffffff')!;
    // Colours are per texture (MOD-031): texture B's #ffffff is a different area and must stay selectable.
    expect(optionB.disabled).toBe(false);
    await user.selectOptions(b!, '#ffffff');
    await user.click(within(dialog).getByRole('button', { name: i18n.t('models:form.impact.save') }));
    expect(onSave).toHaveBeenCalledWith(false, [
      { fromAreaId: 'a-1', toColor: '#ffffff' },
      { fromAreaId: 'b-1', toColor: '#ffffff' },
    ]);
  });

  it('MINOR-1: the newest recheck answer wins even when an older one resolves later', async () => {
    const base: ModelImpact = {
      ...NOTHING,
      quizzes: [{ quizId: 'qz', name: 'Lebka', questions: [{ questionId: 'q', number: 1, reason: 'AREA_REMOVED' }] }],
      removed: [{ textureId: 't-a', areaId: 'a-1', name: 'Lalok' }],
      added: [
        { textureId: 't-a', color: '#ffffff', name: 'Přední lalok' },
        { textureId: 't-a', color: '#eeeeee', name: 'Zadní lalok' },
      ],
    };
    const first = deferred<ModelImpact>();
    const second = deferred<ModelImpact>();
    const recheck = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <ImpactDialog
          pending={{ publish: false, impact: base, promotes: false }}
          model={model}
          recheck={recheck}
          onBack={() => undefined}
          onSave={() => undefined}
        />
      </I18nextProvider>,
    );
    const dialog = await screen.findByRole('alertdialog');
    const select = within(dialog).getByRole('combobox');
    await user.selectOptions(select, '#ffffff');
    await user.selectOptions(select, '#eeeeee');
    // newest: the quiz stays fixed; then the stale one (still broken) arrives late
    second.resolve(NOTHING);
    await waitFor(() => expect(within(dialog).queryByRole('link', { name: /^Lebka/ })).toBeNull());
    first.resolve(base);
    await new Promise((r) => setTimeout(r, 50));
    expect(within(dialog).queryByRole('link', { name: /^Lebka/ })).toBeNull();
    // and a stale failure never shows the warning
    expect(dialog.textContent).not.toContain(i18n.t('models:form.impact.recheckFailed'));
  });

  it('MINOR-1: a stale failure after a newer success shows no warning', async () => {
    const base: ModelImpact = {
      ...NOTHING,
      removed: [{ textureId: 't-a', areaId: 'a-1', name: 'Lalok' }],
      added: [
        { textureId: 't-a', color: '#ffffff', name: 'Přední lalok' },
        { textureId: 't-a', color: '#eeeeee', name: 'Zadní lalok' },
      ],
    };
    const first = deferred<ModelImpact>();
    const second = deferred<ModelImpact>();
    const recheck = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <ImpactDialog
          pending={{ publish: false, impact: base, promotes: false }}
          model={model}
          recheck={recheck}
          onBack={() => undefined}
          onSave={() => undefined}
        />
      </I18nextProvider>,
    );
    const dialog = await screen.findByRole('alertdialog');
    const select = within(dialog).getByRole('combobox');
    await user.selectOptions(select, '#ffffff');
    await user.selectOptions(select, '#eeeeee');
    second.resolve(NOTHING);
    first.reject(new Error('429'));
    await new Promise((r) => setTimeout(r, 50));
    expect(dialog.textContent).not.toContain(i18n.t('models:form.impact.recheckFailed'));
    expect(within(dialog).getByRole('status').textContent).toBe('');
  });

  it('MINOR-2: the only removed area, once mapped, keeps its row and select after the re-check (it can be undone)', async () => {
    const base: ModelImpact = {
      ...NOTHING,
      removed: [{ textureId: 't-a', areaId: 'a-1', name: 'Lalok' }],
      added: [{ textureId: 't-a', color: '#ffffff', name: 'Přední lalok' }],
    };
    // the preview with the mapping: nothing removed any more, the area is relinked
    const recheck = vi.fn(async () => ({
      ...NOTHING,
      relinked: [{ textureId: 't-a', areaId: 'a-1', changes: ['color' as const, 'name' as const] }],
    }));
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <ImpactDialog
          pending={{ publish: false, impact: base, promotes: false }}
          model={model}
          recheck={recheck}
          onBack={() => undefined}
          onSave={() => undefined}
        />
      </I18nextProvider>,
    );
    const dialog = await screen.findByRole('alertdialog');
    await user.selectOptions(within(dialog).getByRole('combobox'), '#ffffff');
    await waitFor(() => expect(recheck).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe(''));
    const region = within(dialog).getByRole('region', { name: i18n.t('models:form.impact.removed.title') });
    expect((within(region).getByRole('combobox') as HTMLSelectElement).value).toBe('#ffffff');
  });
});
