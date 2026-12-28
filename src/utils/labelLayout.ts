/** Where a station's label goes around its dot; hidden when there is no room. */
export type LabelSide = 'right' | 'left' | 'top' | 'bottom' | 'hidden';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelItem {
  id: string;
  /** Centre of the dot, in pixels. */
  x: number;
  y: number;
  /** Size of the label. */
  w: number;
  h: number;
  /** Lower goes first and gets the better spot. */
  rank: number;
  /** Shown even if it has to cover something. */
  isRequired: boolean;
}

/** From the centre of the dot to the edge of the label; matches index.css. */
const OFFSET = 13;
/** Half the space kept clear around a dot. */
const DOT = 9;
/** Air between two labels. */
const GAP = 3;

const SIDES = ['right', 'left', 'top', 'bottom'] as const;

function rectAt({ x, y, w, h }: LabelItem, side: (typeof SIDES)[number]): Rect {
  switch (side) {
    case 'right':
      return { x: x + OFFSET, y: y - h / 2, w, h };
    case 'left':
      return { x: x - OFFSET - w, y: y - h / 2, w, h };
    case 'top':
      return { x: x - w / 2, y: y - OFFSET - h, w, h };
    case 'bottom':
      return { x: x - w / 2, y: y + OFFSET, w, h };
  }
}

function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/**
 * Picks a side for every label so that none covers another, a dot, or the
 * panels floating over the map (`obstacles`).
 */
export function layoutLabels(
  items: LabelItem[],
  obstacles: Rect[],
  view: { w: number; h: number }
): Map<string, LabelSide> {
  const placed: Rect[] = [];
  const result = new Map<string, LabelSide>();
  const dots = items.map((i) => ({ id: i.id, x: i.x - DOT, y: i.y - DOT, w: DOT * 2, h: DOT * 2 }));

  [...items]
    .sort((a, b) => a.rank - b.rank)
    .forEach((item) => {
      const isFree = (r: Rect) =>
        r.x >= 0 &&
        r.y >= 0 &&
        r.x + r.w <= view.w &&
        r.y + r.h <= view.h &&
        !placed.some((p) => overlaps(p, r, GAP)) &&
        !obstacles.some((o) => overlaps(o, r)) &&
        !dots.some((d) => d.id !== item.id && overlaps(d, r));

      const side = SIDES.find((s) => isFree(rectAt(item, s))) ?? (item.isRequired ? 'right' : 'hidden');
      result.set(item.id, side);
      if (side !== 'hidden') placed.push(rectAt(item, side));
    });
  return result;
}
