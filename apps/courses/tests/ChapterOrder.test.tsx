// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ChapterOrder } from '../src/ChapterOrder';
import type { EditorChapter } from '../src/order';

const chapter = (id: string) => ({ chapterId: id, name: id, state: 'published' }) as EditorChapter;

/** A press as WebKit sends the first one after a drag: `mousedown`, `pointerup` and `click`, no `pointerdown`. */
function firstPressAfterDrag(button: HTMLElement) {
  fireEvent.mouseDown(button, { button: 0, buttons: 1 });
  for (const type of ['pointerUp', 'mouseUp', 'click'] as const) {
    const event = createEvent[type](button, { button: 0, detail: 1 });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    fireEvent(button, event);
  }
}

describe('ChapterOrder after a drag (#874)', () => {
  afterEach(cleanup);

  it('takes the first press where no pointerdown comes', async () => {
    const onChange = vi.fn();
    const i18n = await createI18n({ language: 'cs', namespaces: ['courses'] });
    render(
      <I18nextProvider i18n={i18n}>
        <ChapterOrder items={[chapter('a'), chapter('b')]} onChange={onChange} />
      </I18nextProvider>,
    );
    const row = screen.getAllByRole('listitem')[0]!;
    const dataTransfer = { setData: vi.fn(), effectAllowed: 'none' };
    fireEvent.pointerDown(row);
    fireEvent.dragStart(row, { dataTransfer });
    fireEvent.dragEnd(row, { dataTransfer });
    firstPressAfterDrag(screen.getByRole('button', { name: 'Posunout a dolů' }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
