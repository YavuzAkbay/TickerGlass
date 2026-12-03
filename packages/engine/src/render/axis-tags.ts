import { roundRect } from './draw';

/* Price-axis tags: the filled labels that mark a price on the axis. */

export const AXIS_TAG_H = 20;
/** Height of the second line of a tag (the bar countdown). */
export const AXIS_TAG_SUB_H = 15;
/** Left edge of a tag box inside the axis. */
export const AXIS_TAG_X = 3;
/** Text column shared by tick labels and tags, so every number lines up. */
export const AXIS_TEXT_X = 9;
const TAG_RADIUS = 4;
/** Half the height of a tick label's text. */
const TICK_HALF_H = 7;
/** Free space a tick label needs above and below a tag. */
const TICK_GAP = 2;

const DARK_INK = '#0F1214';
const LIGHT_INK = '#FFFFFF';

export interface AxisTag {
  /** Pane-relative y of the price the tag marks. */
  y: number;
  text: string;
  color: string;
  textColor?: string | undefined;
  /** Second, quieter line (countdown to the bar close). */
  sub?: string | null;
  /** Stays level with its price; other tags move out of its way. */
  pinned?: boolean;
}

export interface PlacedAxisTag extends AxisTag {
  top: number;
  height: number;
  /** The second line sits above the price (no room below). */
  subAbove: boolean;
}

/**
 * Vertical positions for the tags of one pane. Pinned tags sit level with their
 * price; each other tag takes the free slot nearest to its own price.
 */
export function layoutAxisTags(tags: readonly AxisTag[], paneHeight: number): PlacedAxisTag[] {
  const clamp = (top: number, h: number) => Math.max(0, Math.min(paneHeight - h, top));
  const placed: PlacedAxisTag[] = tags.map((t) => {
    const height = AXIS_TAG_H + (t.sub ? AXIS_TAG_SUB_H : 0);
    const natural = t.y - AXIS_TAG_H / 2;
    const subAbove = !!t.sub && natural + height > paneHeight;
    return {
      ...t,
      height,
      subAbove,
      top: clamp(natural - (subAbove ? AXIS_TAG_SUB_H : 0), height),
    };
  });
  const taken = placed.filter((t) => t.pinned);
  for (const t of placed.filter((p) => !p.pinned).sort((a, b) => a.y - b.y)) {
    const free = (top: number) =>
      taken.every((o) => top + t.height <= o.top || top >= o.top + o.height);
    if (!free(t.top)) {
      const slots = taken
        .flatMap((o) => [o.top - t.height - 1, o.top + o.height + 1])
        .filter((top) => top >= 0 && top <= paneHeight - t.height && free(top))
        .sort((a, b) => Math.abs(a - t.top) - Math.abs(b - t.top));
      if (slots.length) t.top = slots[0]!;
    }
    taken.push(t);
  }
  return placed;
}

/** Dark or white text, whichever reads better on a `#rgb` / `#rrggbb[aa]` fill. */
export function inkOn(color: string): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}(?:[0-9a-f]{2})?)$/i.exec(color.trim());
  if (!m) return LIGHT_INK;
  const h = m[1]!;
  const channel = (i: number) => {
    const pair = h.length === 3 ? h[i]! + h[i]! : h.slice(i * 2, i * 2 + 2);
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return luminance > 0.22 ? DARK_INK : LIGHT_INK;
}

/** Blank, whole, every tick label a tag would cover, so none peeks out half hidden. */
export function clearCoveredTicks(
  ctx: CanvasRenderingContext2D,
  tickYs: readonly number[],
  tags: readonly PlacedAxisTag[],
  axisWidth: number,
  background: string,
): void {
  ctx.fillStyle = background;
  for (const y of tickYs) {
    const covered = tags.some(
      (t) => y + TICK_HALF_H > t.top - TICK_GAP && y - TICK_HALF_H < t.top + t.height + TICK_GAP,
    );
    if (covered) ctx.fillRect(1, y - TICK_HALF_H, axisWidth - 1, TICK_HALF_H * 2);
  }
}

export function drawAxisTag(
  ctx: CanvasRenderingContext2D,
  tag: PlacedAxisTag,
  axisWidth: number,
  priceFont: string,
  subFont: string,
): void {
  const w = axisWidth - AXIS_TAG_X - 2;
  const ink = tag.textColor ?? inkOn(tag.color);
  ctx.save();
  roundRect(ctx, AXIS_TAG_X, tag.top, w, tag.height, TAG_RADIUS);
  ctx.fillStyle = tag.color;
  ctx.fill();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const priceTop = tag.top + (tag.subAbove ? AXIS_TAG_SUB_H : 0);
  if (tag.sub) {
    // The countdown sits on a shaded strip of the same tag, clipped to its corners.
    const subTop = tag.subAbove ? tag.top : tag.top + AXIS_TAG_H;
    ctx.clip();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.fillRect(AXIS_TAG_X, subTop, w, AXIS_TAG_SUB_H);
    ctx.fillStyle = ink;
    ctx.font = subFont;
    ctx.fillText(tag.sub, AXIS_TEXT_X, subTop + AXIS_TAG_SUB_H / 2 + 0.5);
  }
  ctx.fillStyle = ink;
  ctx.font = priceFont;
  ctx.fillText(tag.text, AXIS_TEXT_X, priceTop + AXIS_TAG_H / 2 + 0.5);
  ctx.restore();
}
