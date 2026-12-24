/** Where the labels of the landing page's stage go so that none lies over another, over a control or over the edge. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * For each label, in the order of its importance, the first of its boxes that lies inside `within` and over nothing that
 * is `blocked` or already placed; `null` = it is not shown. A label with a point of its own in `points` (a quiz letter)
 * also keeps off the points of the others.
 */
export function placeLabels(
  labels: readonly (readonly Box[])[],
  within: Box,
  blocked: readonly Box[],
  points: readonly (Box | null)[] = [],
): (number | null)[] {
  const taken = [...blocked];
  return labels.map((boxes, label) => {
    const others = points[label] ? points.filter((point, i): point is Box => point !== null && i !== label) : [];
    const index = boxes.findIndex(
      (box) =>
        box.left >= within.left &&
        box.top >= within.top &&
        box.right <= within.right &&
        box.bottom <= within.bottom &&
        ![...taken, ...others].some((other) => overlaps(box, other)),
    );
    if (index < 0) return null;
    taken.push(boxes[index]!);
    return index;
  });
}
