// Small rendering helpers: icons, formatting, charts that draw at their real pixel width.
const $ = (q, el = document) => el.querySelector(q);
const icon = (n, size = 16) =>
  `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 2) =>
  v == null || !isFinite(v)
    ? '–'
    : v
        .toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
        .replace('-', '−');
const pct = (v, d = 2) => (v == null ? '–' : (v > 0 ? '+' : '') + num(v, d) + '%');
const usd = (v, d = 2) => (v < 0 ? '−' : '') + '$' + num(Math.abs(v), d);
const susd = (v, d = 0) => (v > 0 ? '+' : '') + usd(v, d);
const big = (b) =>
  Math.abs(b) >= 1000 ? '$' + num(b / 1000, 2) + 'T' : '$' + num(b, b < 10 ? 2 : 0) + 'B';
const bn = (v) => num(v, Math.abs(v) < 10 ? 2 : 1);
const dir = (v) => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
const day = (d, o = { month: 'short', day: 'numeric' }) => d.toLocaleDateString('en-US', o);
const seg = (act, opts, cur, label) =>
  `<div class="seg" role="group" aria-label="${label}">${opts
    .map(
      ([v, t]) =>
        `<button data-act="${act}" data-v="${v}" aria-pressed="${v === cur}">${t}</button>`,
    )
    .join('')}</div>`;

/** Signature instrument: where a value sits on its own range. `dots` are other values on it. */
function gauge({ lo, hi, now, med, dots = [], tone = '', lbl, label = 'Position in range' }) {
  const p = (v) => clamp(((v - lo) / (hi - lo || 1)) * 100, 0, 100).toFixed(1) + '%';
  return `<div class="g ${tone}" role="img" aria-label="${label}">
    ${dots.map((d) => `<i class="g-dot" style="left:${p(d.v)}" title="${d.t}"></i>`).join('')}
    ${med != null ? `<i class="g-med" style="left:${p(med)}"></i>` : ''}
    ${now != null ? `<i class="g-now" style="left:${p(now)}"></i>` : ''}</div>
    ${lbl ? `<div class="g-l">${lbl.map((x) => `<span>${x}</span>`).join('')}</div>` : ''}`;
}

const VIZ = new Map();
let vizId = 0;
/** Placeholder for an SVG drawn at the element's real width; `after` wires pointer handlers. */
function viz(h, draw, after, label = 'Chart') {
  const id = 'v' + ++vizId;
  VIZ.set(id, { h, draw, after });
  return `<div class="viz" data-viz="${id}" role="img" aria-label="${label}" style="${h ? `height:${h}px` : 'height:100%'}"></div>`;
}
function paint(el) {
  const v = VIZ.get(el.dataset.viz);
  const w = el.clientWidth;
  const h = v ? v.h || el.clientHeight : 0;
  if (!v || !w || !h) return;
  el.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${v.draw(w, h)}</svg>`;
  v.after?.(el, w, h);
}
const RO = new ResizeObserver((es) => es.forEach((e) => paint(e.target)));
function mount(root) {
  root.querySelectorAll('[data-viz]').forEach((el) => {
    paint(el);
    RO.observe(el);
  });
  for (const id of VIZ.keys()) if (!document.querySelector(`[data-viz="${id}"]`)) VIZ.delete(id);
}
const path = (a, x, y) =>
  a.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');

function spark(a, w = 84, h = 24) {
  const lo = Math.min(...a);
  const hi = Math.max(...a);
  const d = path(
    a,
    (i) => (i / (a.length - 1)) * w,
    (v) => h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4),
  );
  return `<svg class="spark ${dir(a.at(-1) - a[0])}" width="${w}" height="${h}" aria-hidden="true"><path d="${d}"/></svg>`;
}

/** Scale limits; a draggable level gets headroom so it never sits on the edge. */
function span(all, level) {
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = level == null ? 0 : (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}

/** Line chart with right-hand scale and a hover readout. series: [{a, cls, name}] */
function lines(h, series, { fmt = (v) => num(v, 0), level, dates, area = true, label } = {}) {
  const all = series.flatMap((s) => s.a).filter((v) => v != null);
  if (level != null) all.push(level);
  const [lo, hi] = span(all, level);
  const n = series[0].a.length;
  const long = n > 300;
  const R = 58;
  const y = (v) => h - 22 - ((v - lo) / (hi - lo || 1)) * (h - 36);
  const x = (w) => (i) => (i / (n - 1)) * (w - R);
  const at = (i) =>
    dates?.(i) ??
    day(
      addDays(Math.round(((i - n + 1) * 7) / 5)),
      long ? { month: 'short', year: 'numeric' } : undefined,
    );
  return viz(
    h,
    (w) => {
      const X = x(w);
      const ticks = [0, 1, 2, 3].map((k) => lo + ((hi - lo) * k) / 3);
      const m = series[0];
      const every = w < 420 ? 3 : 5;
      return (
        ticks
          .map(
            (t) =>
              `<line class="grid" x1="0" x2="${w - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${w}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`,
          )
          .join('') +
        Array.from({ length: every }, (_, k) => {
          const i = Math.round(((n - 1) * k) / every);
          return `<text class="ax" x="${X(i)}" y="${h - 4}">${at(i)}</text>`;
        }).join('') +
        (area && !m.a.includes(null)
          ? `<path class="area ${m.cls}" d="${path(m.a, X, y)}L${w - R} ${h - 20}L0 ${h - 20}Z"/>`
          : '') +
        series
          .slice()
          .reverse()
          .map((s) => {
            const from = s.a.findIndex((v) => v != null);
            return `<path class="ln ${s.cls}" d="${path(s.a.slice(from), (i) => X(i + from), y)}"/>`;
          })
          .join('') +
        (level != null
          ? `<line class="lvl" x1="0" x2="${w - R}" y1="${y(level)}" y2="${y(level)}"/>`
          : '') +
        `<line class="hair" y1="8" y2="${h - 20}" visibility="hidden"/>`
      );
    },
    (el, w) => {
      const tip = document.createElement('div');
      tip.className = 'tip';
      el.append(tip);
      el.onpointermove = (e) => {
        const i = clamp(
          Math.round(((e.clientX - el.getBoundingClientRect().left) / (w - R)) * (n - 1)),
          0,
          n - 1,
        );
        const hair = $('.hair', el);
        const px = x(w)(i);
        hair.setAttribute('x1', px);
        hair.setAttribute('x2', px);
        hair.setAttribute('visibility', 'visible');
        tip.innerHTML =
          `<b>${at(i)}</b>` +
          series
            .filter((s) => s.a[i] != null)
            .map((s) => `<span>${s.name} <em>${fmt(s.a[i])}</em></span>`)
            .join('');
        tip.style.left = clamp(px + 10, 0, w - 170) + 'px';
        tip.style.opacity = 1;
      };
      el.onpointerleave = () => {
        tip.style.opacity = 0;
        $('.hair', el).setAttribute('visibility', 'hidden');
      };
    },
    label,
  );
}

/** Squarified treemap: items [{v, ...}] sorted large first. */
function treemap(items, x, y, w, h, out = []) {
  let rest = items.slice();
  let total = rest.reduce((t, i) => t + i.v, 0);
  while (rest.length) {
    const side = Math.min(w, h);
    const k = (w * h) / total;
    let row = [];
    let best = Infinity;
    let sum = 0;
    for (const it of rest) {
      const s = sum + it.v;
      const th = (s * k) / side;
      const worst = Math.max(
        ...[...row, it].map((q) => Math.max((q.v * k) / th / th, (th * th) / (q.v * k))),
      );
      if (worst > best) break;
      best = worst;
      row.push(it);
      sum = s;
    }
    const th = (sum * k) / side;
    let o = 0;
    for (const it of row) {
      const len = (it.v * k) / th;
      out.push(
        w >= h ? { ...it, x, y: y + o, w: th, h: len } : { ...it, x: x + o, y, w: len, h: th },
      );
      o += len;
    }
    if (w >= h) ((x += th), (w -= th));
    else ((y += th), (h -= th));
    total -= sum;
    rest = rest.slice(row.length);
  }
  return out;
}
function heat(list, h, key = 'chg', scale = 3) {
  return viz(
    h,
    (W, H) => {
      const groups = SECTORS.map((n) => {
        const m = list.filter((s) => s.sector === n).sort((a, b) => b.mcap - a.mcap);
        return { n, m, v: m.reduce((t, s) => t + s.mcap ** 0.7, 0) };
      })
        .filter((g) => g.v)
        .sort((a, b) => b.v - a.v);
      return treemap(groups, 0, 0, W, H)
        .map((g) => {
          const top = g.h > 60 && g.w > 60 ? 18 : 0;
          const cells = treemap(
            g.m.map((s) => ({ s, v: s.mcap ** 0.7 })),
            g.x + 1,
            g.y + top,
            g.w - 3,
            g.h - top - 3,
          );
          return (
            (top
              ? `<text class="hm-g" x="${g.x + 3}" y="${g.y + 13}">${g.w > g.n.length * 6.6 ? g.n : g.n.slice(0, Math.floor(g.w / 8)) + '…'}</text>`
              : '') +
            cells
              .map(({ s, x, y, w, h }) => {
                const v = s[key];
                const a = Math.round(clamp(Math.abs(v) / scale, 0.1, 1) * 78);
                return `<g class="hm" data-act="sym" data-v="${s.sym}" tabindex="0" role="button" aria-label="${s.sym} ${pct(v)}"><title>${s.name} ${pct(v)}</title>
            <rect x="${x}" y="${y}" width="${Math.max(0, w - 2)}" height="${Math.max(0, h - 2)}" rx="4" style="fill:color-mix(in srgb,var(--${v >= 0 ? 'up' : 'down'}) ${a}%,var(--raised))"/>
            ${w > 38 && h > 20 ? `<text x="${x + w / 2 - 1}" y="${y + h / 2 + (h > 38 ? -1 : 4)}" text-anchor="middle" style="font-size:${clamp(w / 5, 10, 20)}px">${s.sym}</text>` : ''}
            ${w > 46 && h > 38 ? `<text class="n" x="${x + w / 2 - 1}" y="${y + h / 2 + 15}" text-anchor="middle">${pct(v, 1)}</text>` : ''}</g>`;
              })
              .join('')
          );
        })
        .join('');
    },
    null,
    'Heatmap sized by market cap',
  );
}
