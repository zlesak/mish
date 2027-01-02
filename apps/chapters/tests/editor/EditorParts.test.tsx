// @vitest-environment jsdom
// The editor's dialogs and action bar on their own (#552).
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter } from '@mish/api-client/chapters';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { ConflictDialog, type ConflictDialogProps } from '../../src/editor/ConflictDialog';
import { DeleteChapterDialog, type DeleteChapterDialogProps } from '../../src/editor/DeleteChapterDialog';
import { EditorActionBar, type EditorActionBarProps } from '../../src/editor/EditorActionBar';
import { EditorLeaveDialog } from '../../src/editor/EditorLeaveDialog';
import { ImportChapterDialog } from '../../src/editor/ImportChapterDialog';
import { PublishDialog, type PublishDialogProps } from '../../src/editor/PublishDialog';
import { DEFAULT_CHOICE } from '../../src/access/publish-choice';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';

vi.mock('../../src/editor/VersionsPage', () => ({ ConflictDiff: () => <p>differences</p> }));
vi.mock('../../src/import/ImportAction', () => ({
  MoodleImportDialog: (props: { onOpenEditor: (id: string) => void }) => (
    <button type="button" onClick={() => props.onOpenEditor('c1')}>
      open in editor
    </button>
  ),
}));

let quizzes: { status: number; total: number };
let requests: number;
const fetchSpy = vi.fn(async () => {
  requests++;
  const elements = [
    { id: 'q1', name: 'První kvíz' },
    { id: 'q2', name: 'Druhý kvíz' },
  ];
  return new Response(
    JSON.stringify(quizzes.status === 200 ? { elements, total: quizzes.total, page: 0 } : { status: quizzes.status }),
    { status: quizzes.status, headers: { 'Content-Type': 'application/json' } },
  );
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);
const user = () => userEvent.setup();
const button = (name: string) => screen.getByRole('button', { name });

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/dialog');
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  quizzes = { status: 200, total: 2 };
  requests = 0;
});
afterEach(() => cleanup());

function show(node: ReactNode) {
  const client = testQueryClient();
  const tree = (child: ReactNode) => (
    <I18nextProvider i18n={i18n}>
      <AppLocaleProvider>
        <QueryClientProvider client={client}>{child}</QueryClientProvider>
      </AppLocaleProvider>
    </I18nextProvider>
  );
  const view = render(tree(node));
  return { rerender: (next: ReactNode) => view.rerender(tree(next)) };
}

const disabled = (element: HTMLElement) =>
  element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true';
const pending = (element: HTMLElement) => within(element).queryByRole('progressbar') !== null;

describe('PublishDialog', () => {
  const props: PublishDialogProps = {
    isOpen: true,
    onClose: () => undefined,
    published: true,
    chapterId: 'c1',
    content: { blocks: [] },
    warnings: [],
    notes: [],
    sentence: () => '',
    choice: DEFAULT_CHOICE,
    choiceProblem: null,
    refusal: null,
    readers: null,
    onChoiceChange: () => undefined,
    onChoiceProblem: () => undefined,
    onReadersChange: () => undefined,
    onPublish: () => undefined,
  };

  it('a published chapter does not wait for the form of readers it does not show', async () => {
    const onPublish = vi.fn();
    show(<PublishDialog {...props} onPublish={onPublish} />);
    const confirm = await screen.findByRole('button', { name: t('editor.publishDialog.confirmPlain') });
    expect(disabled(confirm)).toBe(false);
    await user().click(confirm);
    expect(onPublish).toHaveBeenCalledWith({ blocks: [] });
  });

  it('"Zpět" and Escape close it', async () => {
    const onClose = vi.fn();
    show(<PublishDialog {...props} onClose={onClose} />);
    await user().click(await screen.findByRole('button', { name: t('editor.publishDialog.back') }));
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    show(<PublishDialog {...props} onClose={onClose} />);
    await screen.findByRole('alertdialog');
    await user().keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('DeleteChapterDialog', () => {
  const props: DeleteChapterDialogProps = {
    isOpen: true,
    onClose: () => undefined,
    chapter: { id: 'c1', name: 'Femur' } as Chapter,
    isPending: false,
    onConfirm: () => undefined,
  };

  it('the confirm button shows that the delete is on its way', async () => {
    const view = show(<DeleteChapterDialog {...props} />);
    const confirm = () => screen.getByRole('button', { name: new RegExp(t('editor.deleteDialog.confirm')) });
    await screen.findByRole('alertdialog');
    expect(pending(confirm())).toBe(false);
    view.rerender(<DeleteChapterDialog {...props} isPending />);
    expect(pending(confirm())).toBe(true);
  });

  it('says how many more quizzes there are only when the list does not name them all', async () => {
    show(<DeleteChapterDialog {...props} />);
    expect(await screen.findByText('Druhý kvíz')).toBeTruthy();
    expect(screen.getByText('Druhý kvíz').closest('ul')!.children).toHaveLength(2);
    cleanup();
    quizzes.total = 5;
    show(<DeleteChapterDialog {...props} />);
    expect(await screen.findByText(t('editor.deleteDialog.quizzesMore', { count: 3 }))).toBeTruthy();
  });

  it('a list that cannot be read still says what happens to the quizzes', async () => {
    quizzes.status = 500;
    show(<DeleteChapterDialog {...props} />);
    expect(await screen.findByText(t('editor.deleteDialog.quizzesUnknown'))).toBeTruthy();
  });

  it('asks for no quizzes while closed', async () => {
    show(<DeleteChapterDialog {...props} isOpen={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toBe(0);
  });
});

describe('EditorActionBar', () => {
  const props: EditorActionBarProps = {
    editing: true,
    stayed: false,
    published: false,
    manages: true,
    dirty: false,
    saving: null,
    subchapters: 2,
    check: null,
    models: 5,
    previewing: false,
    takesLong: false,
    previewToggleId: 'preview',
    onCancel: () => undefined,
    onTogglePreview: () => undefined,
    onSave: () => undefined,
    onUnpublish: () => undefined,
  };
  const draft = () => document.querySelector<HTMLElement>('[data-opens="draft"]')!;
  const main = () => document.querySelector<HTMLElement>('[data-opens="main"]')!;

  it.each([
    [null, [false, false], [false, false]],
    ['draft', [true, false], [true, true]],
    ['publish', [false, true], [true, true]],
    ['delete', [false, false], [true, true]],
  ] as const)('saving %s: which button is pending, which are disabled', (saving, isPending, isDisabled) => {
    show(<EditorActionBar {...props} saving={saving} />);
    expect([pending(draft()), pending(main())]).toEqual(isPending);
    // A pending button of React Aria is `aria-disabled`; the other one is disabled.
    expect([disabled(draft()) || pending(draft()), disabled(main()) || pending(main())]).toEqual(isDisabled);
    if (saving === 'publish') expect(draft().hasAttribute('disabled')).toBe(true);
    if (saving === 'draft') expect(main().hasAttribute('disabled')).toBe(true);
    // #764: a disabled button loses the focus to <body>; the one that waits keeps it.
    if (saving === 'publish') expect(main().hasAttribute('disabled')).toBe(false);
    if (saving === 'draft') expect(draft().hasAttribute('disabled')).toBe(false);
  });

  // #764: the question about leaving saves a published chapter as a draft would be; its one button waits for it.
  it('a published chapter being saved: its one save button is pending, not disabled', () => {
    show(<EditorActionBar {...props} published saving="draft" />);
    expect(pending(main())).toBe(true);
    expect(main().hasAttribute('disabled')).toBe(false);
  });

  it('each button saves its own way', async () => {
    const onSave = vi.fn();
    show(<EditorActionBar {...props} onSave={onSave} />);
    await user().click(draft());
    await user().click(main());
    expect(onSave.mock.calls).toEqual([['draft'], ['publish']]);
  });

  it('the badge says the state of a stored chapter; the summary counts subchapters and models', () => {
    const view = show(<EditorActionBar {...props} />);
    expect(screen.getByText(t('list.state.draft'))).toBeTruthy();
    expect(screen.queryByText(t('list.state.published'))).toBeNull();
    expect(screen.getByText(t('editor.status.summary', { subchapters: 2, models: 5 }))).toBeTruthy();
    view.rerender(<EditorActionBar {...props} published />);
    expect(screen.getByText(t('list.state.published'))).toBeTruthy();
    expect(screen.queryByText(t('list.state.draft'))).toBeNull();
    view.rerender(<EditorActionBar {...props} editing={false} />);
    expect(screen.queryByText(t('list.state.draft'))).toBeNull();
  });

  it('the preview toggle says whether the preview is on', () => {
    const view = show(<EditorActionBar {...props} />);
    expect(button(t('editor.actions.preview')).getAttribute('aria-pressed')).toBe('false');
    view.rerender(<EditorActionBar {...props} previewing />);
    expect(button(t('editor.actions.backToEdit')).getAttribute('aria-pressed')).toBe('true');
  });

  it('"Zrušit" cancels, beside the buttons and in the menu of a narrow bar', async () => {
    const onCancel = vi.fn();
    const onTogglePreview = vi.fn();
    show(<EditorActionBar {...props} onCancel={onCancel} onTogglePreview={onTogglePreview} />);
    await user().click(button(t('editor.actions.cancel')));
    await user().click(button(i18n.t('common:saveBar.more')));
    await user().click(await screen.findByRole('menuitem', { name: t('editor.actions.cancel') }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onTogglePreview).not.toHaveBeenCalled();
  });
});

describe('ImportChapterDialog', () => {
  it('"open in editor" closes the dialog and takes the import up', async () => {
    const onClose = vi.fn();
    const onImported = vi.fn();
    show(
      <ImportChapterDialog
        chapterId="c1"
        chapter={{ id: 'c1', version: 3, name: 'Femur' } as Chapter}
        dirty={false}
        onClose={onClose}
        onImported={onImported}
      />,
    );
    await user().click(button('open in editor'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith('c1');
  });
});

describe('ConflictDialog', () => {
  const props: ConflictDialogProps = {
    isOpen: true,
    onClose: () => undefined,
    onReload: () => undefined,
    unsettled: null,
    moved: false,
    kept: true,
    dirty: false,
    chapterId: 'c1',
    mine: { blocks: [] },
    showDiff: false,
    onShowDiff: () => undefined,
  };

  it('the button unfolds the differences and folds them again', async () => {
    const onShowDiff = vi.fn();
    const view = show(<ConflictDialog {...props} onShowDiff={onShowDiff} />);
    const unfold = await screen.findByRole('button', { name: t('editor.conflict.showDiff') });
    expect(unfold.getAttribute('aria-expanded')).toBe('false');
    await user().click(unfold);
    view.rerender(<ConflictDialog {...props} onShowDiff={onShowDiff} showDiff />);
    const fold = button(t('editor.conflict.hideDiff'));
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByText('differences')).toBeTruthy();
    await user().click(fold);
    expect(onShowDiff.mock.calls).toEqual([[true], [false]]);
  });

  it('a chapter without an id has nothing to compare with', async () => {
    show(<ConflictDialog {...props} chapterId={undefined} />);
    await screen.findByRole('alertdialog');
    expect(screen.queryByRole('button', { name: t('editor.conflict.showDiff') })).toBeNull();
  });
});

describe('EditorLeaveDialog', () => {
  const nothing = () => undefined;
  const leave = (published: boolean) =>
    show(
      <EditorLeaveDialog
        isOpen
        published={published}
        sending={false}
        onStay={nothing}
        onLeave={nothing}
        onSave={nothing}
      />,
    );

  it('a draft offers to save the draft, a published chapter to save the publication', async () => {
    leave(false);
    expect(await screen.findByText(t('editor.leave.text'))).toBeTruthy();
    expect(button(t('editor.leave.saveDraft'))).toBeTruthy();
    cleanup();
    leave(true);
    expect(await screen.findByText(t('editor.leave.textPublished'))).toBeTruthy();
    expect(button(t('editor.leave.savePublished'))).toBeTruthy();
  });
});
