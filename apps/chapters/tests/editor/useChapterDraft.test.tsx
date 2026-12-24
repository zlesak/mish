// @vitest-environment jsdom
// What a save learns about the typing that went on while it ran (#552).
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChapterDraft, useSaveMark } from '../../src/editor/useChapterDraft';

afterEach(() => cleanup());

const onRevised = vi.fn();
const draftHook = () =>
  renderHook(() => {
    const form = useChapterDraft({ chapter: undefined, restored: undefined, onRevised });
    return { form, markSave: useSaveMark(form) };
  });
const typed = { blocks: [{ id: 'p1', type: 'paragraph' as const, data: { text: 'Text.' } }] };

describe('useChapterDraft', () => {
  it('the document the editor starts with is no edit; another one is, at once', () => {
    const { result } = draftHook();
    const mark = result.current.markSave();
    act(() => result.current.form.typeContent(result.current.form.initialContent));
    expect(mark.edited()).toBe(false);
    // Before React has rendered it: a save asks the editor and reads the answer in the same turn.
    act(() => {
      result.current.form.typeContent(typed);
      expect(mark.edited()).toBe(true);
    });
  });

  it('the report of every keystroke renders the form once, until the content is stored and typed again', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      const form = useChapterDraft({ chapter: undefined, restored: undefined, onRevised });
      return { form, markSave: useSaveMark(form) };
    });
    const type = () => {
      for (let i = 0; i < 5; i++) act(() => result.current.form.startTyping());
    };
    type();
    expect(renders).toBe(2);
    expect(result.current.form.draft.contentChanged).toBe(true);
    const mark = result.current.markSave();
    // A keystroke in the same turn as the answer of a save, before React has rendered it.
    act(() => {
      mark.stayed();
      result.current.form.startTyping();
    });
    expect(result.current.form.draft.contentChanged).toBe(true);
    act(() => result.current.markSave().stayed());
    expect(result.current.form.draft.contentChanged).toBe(false);
    type();
    expect(result.current.form.draft.contentChanged).toBe(true);
  });

  it('a field typed since the save started counts, and stays unsaved with the content', () => {
    const { result } = draftHook();
    const mark = result.current.markSave();
    act(() => result.current.form.typeName('Femur'));
    expect(mark.edited()).toBe(true);
    act(() => mark.stayed());
    expect(result.current.form.draft.contentChanged).toBe(false);
    const next = result.current.markSave();
    act(() => result.current.form.typeContent(typed));
    act(() => next.stayed());
    expect(result.current.form.draft.contentChanged).toBe(true);
  });

  it('a change of model, area or content is said to whoever holds the refused findings', () => {
    const { result } = draftHook();
    onRevised.mockClear();
    act(() => result.current.form.typeName('Femur'));
    act(() => result.current.form.startTyping());
    expect(onRevised).not.toHaveBeenCalled();
    act(() => result.current.form.typeContent(typed));
    act(() => result.current.form.chooseMainModel('femur', () => ''));
    act(() => result.current.form.removeMainArea('s1'));
    expect(onRevised).toHaveBeenCalledTimes(3);
  });
});
