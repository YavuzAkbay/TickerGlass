/**
 * Geometry of "Where the money goes": revenue splitting into what is kept and what it cost.
 * A step is drawn only when it is a real share of the step before it; a loss or a figure that
 * does not fit is reported as a plain number instead of a negative or oversized band.
 */

export interface FlowInput {
  revenue: number | null;
  gross: number | null;
  operating: number | null;
  net: number | null;
}

export type KeptKey = 'revenue' | 'gross' | 'operating' | 'net';
/** Cost of revenue, operating expenses, tax, or the merged steps when one in between is missing. */
export type CostKey = 'cogs' | 'opex' | 'tax' | 'costs' | 'rest';
export type FlowKey = KeptKey | CostKey | 'other';

export interface FlowNode {
  key: FlowKey;
  value: number;
  tone: 'keep' | 'cost';
  x: number;
  y: number;
  h: number;
  /** Where its name goes (the value sits one line below); null when there is no room. */
  label: { x: number; y: number; anchor: 'start' | 'end' } | null;
}

export interface FlowLink {
  key: FlowKey;
  d: string;
  tone: 'keep' | 'cost';
}

export interface FlowFigure {
  key: FlowKey;
  value: number;
}

export interface Flow {
  /** Null when no flow makes sense: show the figures only. */
  diagram: { nodes: FlowNode[]; links: FlowLink[]; height: number } | null;
  /** Everything the diagram does not name. */
  figures: FlowFigure[];
}

export const NODE_W = 10;
/** Below this width the labels are short and the last column's cost moves to the figures. */
export const NARROW_W = 600;
/** Below this the columns' labels run into each other: figures only. */
export const MIN_W = 300;
/** Pixel height of revenue (or of net income, when other income makes it the larger one). */
const SCALE_H = 180;
/** Two lines of label: nodes in one column keep at least this much between their tops. */
const LABEL_H = 34;

interface Step {
  key: KeptKey;
  value: number;
}

/** The kept chain, and how much of net income came from outside it. */
function stepsOf({ revenue, gross, operating, net }: FlowInput): { chain: Step[]; other: number } {
  const chain: Step[] = [];
  let other = 0;
  if (revenue === null || !(revenue > 0)) return { chain, other };
  chain.push({ key: 'revenue', value: revenue });
  const last = () => chain[chain.length - 1]!;
  const fits = (v: number) => v >= 0 && v <= last().value;
  if (gross !== null && fits(gross)) chain.push({ key: 'gross', value: gross });
  if (operating !== null && fits(operating)) chain.push({ key: 'operating', value: operating });
  // Net income after a gross or operating loss did not flow through any drawn step.
  const lossAbove = (gross !== null && gross < 0) || (operating !== null && operating < 0);
  if (net !== null && net >= 0 && !lossAbove) {
    if (fits(net)) chain.push({ key: 'net', value: net });
    // Above gross profit there are unknown expenses in between: no honest inflow to draw.
    else if (last().key !== 'gross') {
      other = net - last().value;
      chain.push({ key: 'net', value: net });
    }
  }
  return { chain, other };
}

const COST_KEYS: Partial<Record<`${KeptKey}>${KeptKey}`, CostKey>> = {
  'revenue>gross': 'cogs',
  'gross>operating': 'opex',
  'operating>net': 'tax',
  'revenue>operating': 'costs',
};

function ribbon(x0: number, y0: number, x1: number, y1: number, t: number): string {
  const from = x0 + NODE_W;
  const mid = (from + x1) / 2;
  const n = (v: number) => Number(v.toFixed(1));
  return (
    `M${n(from)} ${n(y0)}C${n(mid)} ${n(y0)} ${n(mid)} ${n(y1)} ${n(x1)} ${n(y1)}V${n(y1 + t)}` +
    `C${n(mid)} ${n(y1 + t)} ${n(mid)} ${n(y0 + t)} ${n(from)} ${n(y0 + t)}Z`
  );
}

export function buildFlow(input: FlowInput, width: number): Flow {
  const { chain, other } = stepsOf(input);
  const drawn = chain.length >= 2 && width >= MIN_W;
  const figures: FlowFigure[] = [];
  for (const key of ['revenue', 'gross', 'operating', 'net'] as const) {
    const value = input[key];
    if (value !== null && !(drawn && chain.some((s) => s.key === key)))
      figures.push({ key, value });
  }
  if (!drawn) return { diagram: null, figures };

  const narrow = width < NARROW_W;
  const cols = chain.length;
  const k = SCALE_H / Math.max(chain[0]!.value, chain[cols - 1]!.value);
  const heightOf = (v: number) => Math.max(2, v * k);
  const xOf = (c: number) => (c * (width - NODE_W)) / (cols - 1);
  const topOf = (c: number) => (narrow ? LABEL_H : 4) + (cols - 1 - c) * 6;
  const under = (y: number, h: number) => y + Math.max(h + (narrow ? 24 : 30), LABEL_H);

  const nodes: FlowNode[] = [];
  const links: FlowLink[] = [];
  const add = (
    key: FlowKey,
    value: number,
    tone: 'keep' | 'cost',
    col: number,
    y: number,
  ): FlowNode => {
    const x = xOf(col);
    const atEnd = col === cols - 1;
    let label: FlowNode['label'] = atEnd
      ? { x: x - 8, y: y + 12, anchor: 'end' }
      : { x: x + NODE_W + 8, y: y + 12, anchor: 'start' };
    // Under its node: the ribbon leaves upwards, towards net income.
    if (key === 'other')
      label = { x: x + NODE_W + 8, y: y + heightOf(value) + 14, anchor: 'start' };
    if (atEnd && narrow) {
      // What was kept is named above its node; there is no room beside the cost.
      label = tone === 'keep' ? { x: width, y: y - 18, anchor: 'end' } : null;
      if (!label) figures.push({ key, value });
    }
    const node = { key, value, tone, x, y, h: heightOf(value), label };
    nodes.push(node);
    return node;
  };

  let prev = add('revenue', chain[0]!.value, 'keep', 0, topOf(0));
  let bottomOfPrev = { y: prev.y, h: prev.h };
  for (let c = 1; c < cols; c++) {
    const step = chain[c]!;
    const from = chain[c - 1]!;
    const inflow = c === cols - 1 ? other : 0;
    const through = Math.min(from.value, step.value);
    const kept = add(step.key, step.value, 'keep', c, topOf(c));
    links.push({
      key: step.key,
      tone: 'keep',
      d: ribbon(prev.x, prev.y, kept.x, kept.y, heightOf(through)),
    });
    let bottom = { y: kept.y, h: kept.h };
    const spent = from.value - through;
    if (spent > 0) {
      const key = COST_KEYS[`${from.key}>${step.key}`] ?? 'rest';
      const cost = add(key, spent, 'cost', c, under(kept.y, kept.h));
      links.push({
        key,
        tone: 'cost',
        d: ribbon(prev.x, prev.y + through * k, cost.x, cost.y, cost.h),
      });
      bottom = { y: cost.y, h: cost.h };
    }
    if (inflow > 0) {
      const source = add('other', inflow, 'keep', c - 1, under(bottomOfPrev.y, bottomOfPrev.h));
      links.push({
        key: 'other',
        tone: 'keep',
        d: ribbon(source.x, source.y, kept.x, kept.y + through * k, source.h),
      });
    }
    prev = kept;
    bottomOfPrev = bottom;
  }

  const height = Math.ceil(
    Math.max(...nodes.map((n) => Math.max(n.y + n.h, n.label ? n.label.y + 18 : 0))) + 4,
  );
  return { diagram: { nodes, links, height }, figures };
}
