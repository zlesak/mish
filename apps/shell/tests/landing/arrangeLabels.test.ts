// @vitest-environment jsdom
// #611: the callouts in the page get the side or the place that labelLayout.ts finds for them. jsdom has no layout, so
// the sizes are given here.
import { afterEach, describe, expect, it } from 'vitest';
import { arrangeLabels, COVERS_STAGE } from '../../src/landing/arrangeLabels';

const rect = (left: number, top: number, width: number, height: number) => () =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

function callout(stage: HTMLElement, x: number, data: Record<string, string>, y = 200) {
  const element = document.createElement('div');
  Object.assign(element.dataset, { callout: '', side: 'right', ...data });
  element.getBoundingClientRect = rect(x, y, 0, 0);
  const chip = document.createElement('span');
  Object.defineProperties(chip, { offsetWidth: { value: 80 }, offsetHeight: { value: 20 }, offsetTop: { value: -60 } });
  element.append(chip);
  stage.append(element);
  return element;
}

function stageOf() {
  const stage = document.createElement('div');
  stage.getBoundingClientRect = rect(0, 0, 400, 300);
  document.body.append(stage);
  return stage;
}

afterEach(() => document.body.replaceChildren());

describe('arrangeLabels', () => {
  it('turns a name near the edge to the other side and hides one that has no place left', () => {
    const stage = stageOf();
    const [first, second, third] = [callout(stage, 360, {}), callout(stage, 360, {}), callout(stage, 360, {})];
    arrangeLabels(stage, stage);
    expect([first!.dataset['at'], first!.dataset['visible']]).toEqual(['left', 'true']);
    expect([second!.hasAttribute('data-below'), third!.dataset['visible']]).toEqual([true, 'false']);
  });

  it('moves a letter beside its point instead of hiding it, joined to it by a line', () => {
    const stage = stageOf();
    const first = callout(stage, 200, { letter: 'open' });
    const second = callout(stage, 200, { letter: 'open' });
    arrangeLabels(stage, stage);
    // Both points are at one place, so neither letter may lie on it: it would seem to name the other too.
    expect([first, second].map((element) => element.style.getPropertyValue('--nudge-y'))).toEqual(['-24px', '24px']);
    expect(second.hasAttribute('data-nudged')).toBe(true);
    expect(second.style.getPropertyValue('--lead-length')).toBe('24px');
    expect(second.style.getPropertyValue('--lead-angle')).toBe('90deg');
  });

  it('never lays a name over the point of another one', () => {
    const stage = stageOf();
    // The first name would lie, to the right, over the point of the second.
    const first = callout(stage, 200, {});
    const second = callout(stage, 250, {}, 150);
    arrangeLabels(stage, stage);
    expect([first.dataset['at'], second.dataset['visible']]).toEqual(['left', 'true']);
  });

  it('puts a name under its point when there is no room above it, rather than hiding it', () => {
    const stage = stageOf();
    // To the right is the edge, to the left the point of the second name.
    const first = callout(stage, 360, {});
    callout(stage, 320, {}, 150);
    arrangeLabels(stage, stage);
    expect([first.dataset['visible'], first.hasAttribute('data-below')]).toEqual(['true', true]);
  });

  it('takes only the callouts of the layer asked for: the hidden poster does not take the places', () => {
    const stage = stageOf();
    const poster = stage.appendChild(document.createElement('div'));
    const live = stage.appendChild(document.createElement('div'));
    callout(poster, 100, {});
    const shown = callout(live, 100, {});
    arrangeLabels(stage, live);
    expect(shown.dataset['visible']).toBe('true');
  });

  it('hides what is behind the model and what a card covers', () => {
    const stage = stageOf();
    const behind = callout(stage, 100, { behind: '' });
    const covered = callout(stage, 250, {});
    const card = document.createElement('div');
    card.setAttribute(COVERS_STAGE, '');
    card.getBoundingClientRect = rect(0, 0, 400, 300);
    document.body.append(card);
    arrangeLabels(stage, stage);
    expect([behind.dataset['visible'], covered.dataset['visible']]).toEqual(['false', 'false']);
  });
});
