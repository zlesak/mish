// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { placeTopLayer } from '../../src/react/topLayer';

describe('placeTopLayer', () => {
  it('its cleanup hides the list it showed and no longer follows the page', () => {
    const list = document.createElement('ul');
    const box = document.createElement('div');
    document.body.append(list, box);
    let open = false;
    list.matches = (() => open) as unknown as HTMLElement['matches'];
    list.showPopover = vi.fn(() => void (open = true));
    list.hidePopover = vi.fn(() => void (open = false));
    const stop = placeTopLayer(list, box);
    expect(list.showPopover).toHaveBeenCalledOnce();
    stop();
    expect(list.hidePopover).toHaveBeenCalledOnce();
    const place = vi.spyOn(box, 'getBoundingClientRect');
    window.dispatchEvent(new Event('resize'));
    expect(place).not.toHaveBeenCalled();
    list.remove();
    box.remove();
  });
});
